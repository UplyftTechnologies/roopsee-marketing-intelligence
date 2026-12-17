import { useMemo, useState } from 'react'
import { inr, num, useApi, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Loading, Search, Table } from '../ui'

const day = (s) => new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const when = (s) => `${day(s)}, ${s.slice(11, 16)}`
const norm = (s) => String(s ?? '').toLowerCase()

/** What each table is, in the words of the page. The keys are the ones of /api/inventory/table/<key> and of the Excel download. */
export const TABS = [
  { tab: 'purchases', key: 'purchases', label: 'Purchases', sub: 'Every purchase, with the product sheet\'s prices and the batch it went into (blank when no single batch fits). Same columns as the production export.' },
  { tab: 'sales', key: 'sales', label: 'Sales & write-offs', sub: 'Sales, write-offs and returns, with the product sheet\'s prices and the batch they came from (blank when no single batch fits). Write-offs are not sales.' },
  { tab: 'units', key: 'units', label: 'Unit movements', sub: 'Every movement split into one row per unit, whatever its quantity: a purchase of 5 is 5 rows. Stock before / after is for that one unit, worked out from the level the ledger recorded after the movement.' },
  { tab: 'sheet', key: 'sheet', label: 'Product sheet', sub: 'The whole product sheet (master_products), as in Supabase. The Nykaa, Tira and Broadway prices are typed by hand in the sheet: no page uses them for pricing.' },
]

const MONEY = /(^|\.)(MRP|Selling Price|Nykaa Price|Tira Price|Broadway Price|Source MRP|Sourcing price pp)$/
const ID = /(^|\.)(id|product_id|movement_id|unit_no)$/
const LONG = /Description|Ingredients|Images|Product Link/
const PREFIX = [[/^master_data\./, 'Sheet · '], [/^inventory_batches\./, 'Batch · '], [/^inventory_movements\./, 'Movement · ']]
const label = (h) => PREFIX.reduce((t, [re, p]) => t.replace(re, p), h)
const KIND_TONE = { Purchase: 'good', 'Write-off': 'bad', Return: 'warn' }

/** A row of Sales & write-offs in the words of the Movements tab. */
const salesKind = (r) => (r['inventory_movements.source'] === 'writeoff' ? 'Write-off' : r['inventory_movements.type'] === 'return' ? 'Return'
  : r['inventory_movements.source'] === 'app' ? 'App sale' : r['inventory_movements.source'] === 'website' ? 'Website sale' : 'Sale')
const KINDS = { units: (r) => r.kind, sales: salesKind }

function cell(v, h) {
  if (v === null || v === undefined || v === '') return <span className="muted">–</span>
  if (typeof v === 'number') {
    if (/(^|\.)unit_change$/.test(h)) return v > 0 ? `+${v}` : `−${-v}`
    if (MONEY.test(h)) return inr(v)
    return ID.test(h) || !Number.isInteger(v) ? String(v) : num(v)  // ids and decimals (a rating of 4.4) are not rounded or given thousands separators
  }
  const s = String(v)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return <span className="nw">{when(s)}</span>
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return <span className="nw">{day(s)}</span>
  return s.length > 70 ? <span title={s}>{s.slice(0, 70)}…</span> : s
}

/** Downloads tables as an Excel file built on the server (all rows, not what the filters leave on screen). */
export function ExcelBtn({ tables, children, small = true, sourcing = false }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      const qs = [tables ? `tables=${encodeURIComponent(tables)}` : '', sourcing ? 'sourcing=1' : ''].filter(Boolean).join('&')
      const res = await fetch(`/api/inventory/export.xlsx${qs ? `?${qs}` : ''}`)
      if (!res.ok) throw new Error((await res.text()).slice(0, 160) || `Error ${res.status}`)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'inventory.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <span className="export-grp">
      <button type="button" className={`btn${small ? ' small' : ''}`} onClick={go} disabled={busy} title="Download as an Excel file: every row, whatever the filters on screen">{busy ? 'Preparing…' : children || 'Download Excel'}</button>
      {err && <span className="muted" role="alert" style={{ color: 'var(--bad, #b91c1c)' }}> {err}</span>}
    </span>
  )
}

function TableCard({ info, d, sourcing }) {
  const k = info.key
  const [search, setSearch] = usePersisted(`inventory.${k}.search`, '')
  const [kind, setKind] = usePersisted(`inventory.${k}.kind`, '')
  const kindOf = KINDS[k]
  const kinds = useMemo(() => (kindOf ? [...new Set(d.rows.map(kindOf))].sort() : []), [d.rows, kindOf])
  const q = norm(search)
  const rows = useMemo(() => d.rows.filter((r) => (!kind || kindOf(r) === kind) && (!q || d.columns.some((c) => typeof r[c] !== 'number' && norm(r[c]).includes(q)))), [d.rows, d.columns, q, kind, kindOf])
  const cols = d.columns.map((h) => ({
    label: label(h), sortBy: (r) => r[h] ?? '', num: typeof d.rows[0]?.[h] === 'number' && !ID.test(h), hidden: LONG.test(h),
    cls: /(^|\.)(id|unit_id|order_id|barcode|bar_code)$/.test(h) ? 'mono nw' : undefined,
    render: (r) => (h === 'kind' || (kindOf && h === 'inventory_movements.type') ? <Badge tone={KIND_TONE[kindOf(r)]}>{kindOf(r)}</Badge> : cell(r[h], h)),
  }))
  const fields = d.columns.map((h) => [h, (r) => r[h]])
  return (
    <Card title={`${num(rows.length)}${rows.length === d.rows.length ? '' : ` of ${num(d.rows.length)}`} rows`} sub={info.sub}
      right={<><ExcelBtn tables={k} sourcing={sourcing} /> <ExportBtn rows={rows} fields={fields} name={`inventory-${k}`} /></>}>
      {d.truncated && <div className="banner err" role="note">Only the first {num(d.rows.length)} rows are shown. The Excel file has every row.</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <Search value={search} onChange={setSearch} placeholder="Search any column" />
      </div>
      {kindOf && <Chips options={[{ value: '', label: `All (${num(d.rows.length)})` }, ...kinds.map((x) => ({ value: x, label: `${x} (${num(d.rows.filter((r) => kindOf(r) === x).length)})` }))]} value={kind} onChange={setKind} />}
      <div style={{ marginTop: 10 }}>
        <Table id={`inventory-${k}`} cols={cols} rows={rows} scroll resetKey={JSON.stringify([search, kind])} empty="No rows match." />
      </div>
    </Card>
  )
}

/** One of the tables of TABS, read from the server when its tab is opened. */
export function TableTab({ info, sourcing = false, version = 0 }) {
  const state = useApi(`/inventory/table/${info.key}`, { sourcing: sourcing ? 1 : undefined, v: version || undefined }, { scoped: false })  // v: read again after an import
  return <Loading state={state}>{(d) => <TableCard info={info} d={d} sourcing={sourcing} />}</Loading>
}
