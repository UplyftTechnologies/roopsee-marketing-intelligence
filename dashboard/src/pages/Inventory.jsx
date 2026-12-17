import { useMemo, useState } from 'react'
import { inr, num, useApi, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Loading, Search, Table } from '../ui'
import { Thumb } from './prices/common'
import { ExcelBtn, TABS, TableTab } from './InventoryTables'
import SourcingImport from './SourcingImport'
import './Prices.css'

const day = (s) => (s ? new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–')
const when = (s) => (s ? `${day(s)}, ${s.slice(11, 16)}` : '–')
const uniq = (rows, key) => [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b))
const norm = (s) => String(s ?? '').toLowerCase()

const STATUS = {  // rank = order on the page (what needs action first)
  out: { label: 'Out of stock', tone: 'bad', rank: 0 },
  expiring: { label: 'Expiring', tone: 'warn', rank: 1 },
  low: { label: 'Low', tone: 'warn', rank: 2 },
  idle: { label: 'Not selling', tone: '', rank: 3 },
  ok: { label: 'OK', tone: 'good', rank: 4 },
}
const KIND_TONE = { Purchase: 'good', 'Website sale': '', 'App sale': '', 'Write-off': 'bad' }
const expiryText = (days) => (days == null ? '' : days < 0 ? `expired ${num(-days)} d ago` : days === 0 ? 'expires today' : `${num(days)} d left`)

function Product({ r, children }) {
  return (
    <div className="pi-product" style={{ minWidth: 240 }}>
      <Thumb image={r.image} />
      <div>
        <div className="pi-name" title={r.name}>{r.name}</div>
        <div className="pi-sub">{[r.brand, r.size].filter(Boolean).join(' · ')}</div>
        {children}
      </div>
    </div>
  )
}

const select = (label, value, set, options) => (
  <select className="field" aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
    <option value="">{label}</option>
    {options.map((x) => <option key={x} value={x}>{x}</option>)}
  </select>
)

function StockTab({ data, view, setView, sourcing }) {
  const { rules } = data
  const [search, setSearch] = usePersisted('inventory.search', '')
  const [brand, setBrand] = usePersisted('inventory.brand', '')
  const [category, setCategory] = usePersisted('inventory.category', '')
  const VIEWS = [
    { value: '', label: 'All products' },
    { value: 'out', label: `Out of stock (${num(data.kpis.out)})` },
    { value: 'expiring', label: `Expiring in ${rules.expiry_days} days (${num(data.kpis.expiring)})` },
    { value: 'low', label: `Low stock (${num(data.kpis.low)})` },
    { value: 'idle', label: `Not selling (${num(data.kpis.idle)})` },
    { value: 'near', label: `Flagged near expiry (${num(data.kpis.near)})` },
    ...(data.kpis.mismatch || view === 'mismatch' ? [{ value: 'mismatch', label: `Stock ≠ batches (${num(data.kpis.mismatch)})` }] : []),
  ]
  const match = {
    out: (r) => r.stock <= 0, expiring: (r) => r.expiring_units > 0 || r.expired_units > 0, idle: (r) => r.stock > 0 && !r.sold,
    low: (r) => r.stock > 0 && (r.stock <= rules.low_units || (r.days_cover != null && r.days_cover < rules.low_cover_days)),
    near: (r) => r.near_batches > 0, mismatch: (r) => r.mismatch,
  }
  const q = norm(search)
  const rows = useMemo(() => data.rows
    .filter((r) => (!brand || r.brand === brand) && (!category || r.category === category) && (!view || match[view]?.(r))
      && (!q || norm(`${r.name} ${r.brand} ${r.product_id}`).includes(q)))
    .sort((a, b) => STATUS[a.status].rank - STATUS[b.status].rank || b.sold - a.sold || a.name.localeCompare(b.name)),
  [data.rows, brand, category, view, q])  // eslint-disable-line react-hooks/exhaustive-deps

  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Status', sortBy: (r) => STATUS[r.status].rank, render: (r) => <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge> },
    { label: 'In stock', key: 'stock', num: true, render: (r) => <b>{num(r.stock)}</b> },
    { label: `Sold (${rules.sales_days} d)`, key: 'sold', num: true, render: (r) => num(r.sold) },
    { label: 'Days of cover', key: 'days_cover', num: true, render: (r) => (r.days_cover == null ? '–' : num(r.days_cover)) },
    { label: 'Batches', key: 'batches', num: true, render: (r) => num(r.batches) },
    { label: 'Next expiry', sortBy: (r) => r.next_expiry || '9999', render: (r) => (r.next_expiry
      ? <div>{day(r.next_expiry)}<span className={`pi-sub${r.days_to_expiry <= rules.expiry_days ? ' bad' : ''}`}>{expiryText(r.days_to_expiry)}</span></div>
      : <span className="muted">{r.stock > 0 ? 'No date' : '–'}</span>) },
    { label: 'Stock value', key: 'value', num: true, render: (r) => inr(r.value) },
    { label: 'Selling price', key: 'price', num: true, render: (r) => inr(r.price) },
    { label: 'Last sale', sortBy: (r) => r.last_sale || '', render: (r) => day(r.last_sale) },
    { label: 'Last purchase', sortBy: (r) => r.last_purchase || '', render: (r) => day(r.last_purchase) },
    ...(sourcing ? [
      { label: 'Source MRP', key: 'source_mrp', num: true, render: (r) => inr(r.source_mrp) },
      { label: 'Sourcing price pp', key: 'sourcing_pp', num: true, render: (r) => inr(r.sourcing_pp) },
      { label: 'Brand Sourcing', key: 'brand_sourcing', render: (r) => r.brand_sourcing || '–' },
    ] : []),
    { label: 'Written off', key: 'written_off', num: true, hidden: true, render: (r) => num(r.written_off) },
    { label: 'Category', key: 'category', hidden: true },
    { label: 'Product ID', key: 'product_id', cls: 'mono nw', hidden: true },
  ]
  const fields = [['Product id', 'product_id'], ['Product', 'name'], ['Brand', 'brand'], ['Category', 'category'], ['Size', 'size'], ['Status', (r) => STATUS[r.status].label],
    ['In stock', 'stock'], [`Sold (last ${rules.sales_days} days)`, 'sold'], ['Days of cover', 'days_cover'], ['Batches', 'batches'], ['Next expiry', 'next_expiry'],
    ['Units expiring', 'expiring_units'], ['Units expired', 'expired_units'], ['Stock value', 'value'], ['Selling price', 'price'], ['Written off', 'written_off'],
    ['Last sale', (r) => r.last_sale?.slice(0, 10)], ['Last purchase', (r) => r.last_purchase?.slice(0, 10)],
    ...(sourcing ? [['Source MRP', 'source_mrp'], ['Sourcing price pp', 'sourcing_pp'], ['Brand Sourcing', 'brand_sourcing']] : [])]

  return (
    <Card title={`${num(rows.length)} of ${num(data.rows.length)} products`}
      sub={`Out of stock and expiring first, then the fastest sellers. Low = ${rules.low_units} units or fewer, or under ${rules.low_cover_days} days of cover at the last ${rules.sales_days} days' pace. Write-offs are not counted as sales.`}
      right={<><ExcelBtn tables="stock" sourcing={sourcing} /> <ExportBtn rows={rows} fields={fields} name="inventory-stock" /></>}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <Search value={search} onChange={setSearch} placeholder="Search product, brand or ID" />
        {select('All brands', brand, setBrand, uniq(data.rows, 'brand'))}
        {select('All categories', category, setCategory, uniq(data.rows, 'category'))}
      </div>
      <Chips options={VIEWS} value={view} onChange={setView} />
      <div style={{ marginTop: 10 }}>
        <Table id="inventory-stock" cols={cols} rows={rows} scroll resetKey={JSON.stringify([search, brand, category, view])} empty="No products match these filters." />
      </div>
    </Card>
  )
}

function BatchesTab({ data }) {
  const { rules } = data
  const [search, setSearch] = usePersisted('inventory.batch.search', '')
  const [view, setView] = usePersisted('inventory.batch.view', 'stock')
  const live = (r) => r.quantity > 0
  const match = {
    stock: live, all: () => true,
    expiring: (r) => live(r) && r.days_to_expiry != null && r.days_to_expiry <= rules.expiry_days,
    near: (r) => live(r) && !!r.expiry_alert,
    undated: (r) => live(r) && !r.expiry_date,
  }
  const count = (k) => data.batches.filter(match[k]).length
  const VIEWS = [
    { value: 'stock', label: `In stock (${num(count('stock'))})` },
    { value: 'expiring', label: `Expiring in ${rules.expiry_days} days (${num(count('expiring'))})` },
    { value: 'near', label: `Flagged near expiry (${num(count('near'))})` },
    { value: 'undated', label: `No expiry date (${num(count('undated'))})` },
    { value: 'all', label: `All incl. sold out (${num(count('all'))})` },
  ]
  const q = norm(search)
  const rows = useMemo(() => data.batches.filter((r) => match[view](r) && (!q || norm(`${r.name} ${r.brand} ${r.product_id} ${r.barcode}`).includes(q))),
    [data.batches, view, q])  // eslint-disable-line react-hooks/exhaustive-deps
  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Units left', key: 'quantity', num: true, render: (r) => <b>{num(r.quantity)}</b> },
    { label: 'Expiry', sortBy: (r) => r.expiry_date || '9999', render: (r) => (r.expiry_date ? day(r.expiry_date) : <span className="muted">No date</span>) },
    { label: 'Time left', key: 'days_to_expiry', num: true, render: (r) => (r.days_to_expiry == null ? '–' : <span className={r.quantity > 0 && r.days_to_expiry <= rules.expiry_days ? 'pi-sub bad' : ''}>{expiryText(r.days_to_expiry)}</span>) },
    { label: 'Shop flag', key: 'expiry_alert', render: (r) => (r.expiry_alert ? <Badge tone="warn">Near expiry</Badge> : '') },
    { label: 'Procured', sortBy: (r) => r.procured_on || '', render: (r) => day(r.procured_on) },
    { label: 'Received', sortBy: (r) => r.received_at || '', render: (r) => when(r.received_at) },
    { label: 'Barcode', key: 'barcode', cls: 'mono nw' },
    { label: 'Batch', key: 'id', cls: 'mono nw', hidden: true },
  ]
  const fields = [['Batch', 'id'], ['Product id', 'product_id'], ['Product', 'name'], ['Brand', 'brand'], ['Units left', 'quantity'], ['Expiry', 'expiry_date'],
    ['Days to expiry', 'days_to_expiry'], ['Shop flag', 'expiry_alert'], ['Procured', 'procured_on'], ['Received', (r) => r.received_at?.slice(0, 16).replace('T', ' ')], ['Barcode', 'barcode']]
  return (
    <Card title={`${num(rows.length)} batches`} sub="Every lot received, soonest expiry first. “Shop flag” is the near-expiry alert already set in the shop's inventory system."
      right={<><ExcelBtn tables="batches" /> <ExportBtn rows={rows} fields={fields} name="inventory-batches" /></>}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <Search value={search} onChange={setSearch} placeholder="Search product, brand, ID or barcode" />
      </div>
      <Chips options={VIEWS} value={view} onChange={setView} />
      <div style={{ marginTop: 10 }}>
        <Table id="inventory-batches" cols={cols} rows={rows} scroll resetKey={JSON.stringify([search, view])} empty="No batches match." />
      </div>
    </Card>
  )
}

function MovementsTab({ data }) {
  const [search, setSearch] = usePersisted('inventory.move.search', '')
  const [kind, setKind] = usePersisted('inventory.move.kind', '')
  const kinds = ['Purchase', 'Website sale', 'App sale', 'Write-off']
  const counts = useMemo(() => Object.fromEntries(kinds.map((k) => [k, data.movements.filter((r) => r.kind === k).length])), [data.movements])  // eslint-disable-line react-hooks/exhaustive-deps
  const VIEWS = [{ value: '', label: `All (${num(data.movements.length)})` }, ...kinds.map((k) => ({ value: k, label: `${k}s (${num(counts[k])})` }))]
  const q = norm(search)
  const rows = useMemo(() => data.movements.filter((r) => (!kind || r.kind === kind) && (!q || norm(`${r.name} ${r.brand} ${r.product_id} ${r.order_id} ${r.barcode}`).includes(q))),
    [data.movements, kind, q])
  const cols = [
    { label: 'When', sortBy: 'created_at', render: (r) => <span className="nw">{when(r.created_at)}</span> },
    { label: 'Product', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Type', sortBy: 'kind', render: (r) => <Badge tone={KIND_TONE[r.kind]}>{r.kind}</Badge> },
    { label: 'Units', key: 'quantity', num: true, render: (r) => <b>{r.type === 'purchase' ? '+' : '−'}{num(r.quantity)}</b> },
    { label: 'Stock after', key: 'stock_after', num: true, render: (r) => num(r.stock_after) },
    { label: 'Expiry', sortBy: (r) => r.expiry_date || '', render: (r) => (r.expiry_date ? day(r.expiry_date) : '') },
    { label: 'Order', key: 'order_id', cls: 'mono nw', render: (r) => (r.order_id ? r.order_id.slice(0, 8) : '') },
    { label: 'Barcode', key: 'barcode', cls: 'mono nw', hidden: true },
  ]
  const fields = [['When', (r) => r.created_at?.slice(0, 16).replace('T', ' ')], ['Product id', 'product_id'], ['Product', 'name'], ['Brand', 'brand'], ['Type', 'kind'],
    ['Units', (r) => (r.type === 'purchase' ? r.quantity : -r.quantity)], ['Stock after', 'stock_after'], ['Expiry', 'expiry_date'], ['Order', 'order_id'], ['Barcode', 'barcode']]
  return (
    <Card title={`${num(rows.length)} movements`}
      sub={data.movements_total > data.movements.length ? `The newest ${num(data.movements.length)} of ${num(data.movements_total)}. Newest first.` : 'Every purchase, sale and write-off, newest first.'}
      right={<><ExcelBtn tables="movements" /> <ExportBtn rows={rows} fields={fields} name="inventory-movements" /></>}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <Search value={search} onChange={setSearch} placeholder="Search product, brand, ID or order" />
      </div>
      <Chips options={VIEWS} value={kind} onChange={setKind} />
      <div style={{ marginTop: 10 }}>
        <Table id="inventory-movements" cols={cols} rows={rows} scroll resetKey={JSON.stringify([search, kind])} empty="No movements match." />
      </div>
    </Card>
  )
}

function InventoryPage({ data, reload, version }) {
  const [tab, setTab] = usePersisted('inventory.tab', 'stock')
  const [sourcing, setSourcing] = usePersisted('inventory.sourcing', true)  // show Source MRP, Sourcing price pp and Brand Sourcing
  const [importing, setImporting] = useState(false)
  const [view, setView] = usePersisted('inventory.view', '')
  const { kpis, rules } = data
  const open = (v) => () => { setView(v); setTab('stock') }
  if (!data.rows.length) return <div className="empty">No inventory data yet. Use Refresh dashboard to load it.</div>
  return (
    <>
      {data.catalog_linked === 0 && <div className="banner err" role="note">Product names are not loaded yet. Use Refresh dashboard once more to pull the catalog.</div>}
      <div className="kpis">
        <Kpi label="Units in stock" value={num(kpis.units)} note={`worth ${inr(kpis.value)} at selling price · ${num(kpis.products)} products`} onClick={open('')} />
        <Kpi label="Out of stock" value={num(kpis.out)} note={`of ${num(kpis.products)} products`} onClick={open('out')} />
        <Kpi label="Low stock" value={num(kpis.low)} note={`${rules.low_units} units or fewer, or under ${rules.low_cover_days} days of cover`} onClick={open('low')} />
        <Kpi label={`Expiring in ${rules.expiry_days} days`} value={num(kpis.expiring)} note={`${num(kpis.expiring_units)} units · ${num(kpis.expired_units)} already expired`} onClick={open('expiring')} />
        <Kpi label="Not selling" value={num(kpis.idle)} note={`in stock, no sale in ${rules.sales_days} days`} onClick={open('idle')} />
      </div>
      <nav className="pi-tabs" aria-label="Inventory view">
        {[['stock', 'Stock'], ['batches', 'Batches & expiry'], ['moves', 'Movements'], ...TABS.map((t) => [t.tab, t.label])].map(([key, label]) => (
          <button type="button" key={key} className={tab === key ? 'on' : ''} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>
        ))}
      </nav>
      <div className="pi-sub" style={{ margin: '8px 0', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        {data.as_of && <span>Stock as last changed {when(data.as_of)} · as of the last Refresh</span>}
        <ExcelBtn sourcing={sourcing}>Download all tables (Excel)</ExcelBtn>
        <button type="button" className="btn small" onClick={() => setImporting(true)}>Import sourcing sheet</button>
        <label className="toggle" title="Show Source MRP, Sourcing price pp and Brand Sourcing in the Stock, Purchases, Sales & write-offs, Unit movements and Product sheet tabs, and in their Excel files">
          <input type="checkbox" checked={sourcing} onChange={(e) => setSourcing(e.target.checked)} /> Sourcing columns</label>
      </div>
      {importing && <SourcingImport onClose={() => setImporting(false)} onSaved={reload} />}
      {tab === 'stock' && <StockTab data={data} view={view} setView={setView} sourcing={sourcing} />}
      {tab === 'batches' && <BatchesTab data={data} />}
      {tab === 'moves' && <MovementsTab data={data} />}
      {TABS.filter((t) => t.tab === tab).map((t) => <TableTab key={t.tab} info={t} sourcing={sourcing} version={version} />)}
    </>
  )
}

export default function Inventory() {
  const [version, setVersion] = useState(0)  // raised when the sourcing sheet was saved or undone: every table is read again
  const state = useApi('/inventory', { v: version || undefined }, { scoped: false })
  return <Loading state={state}>{(data) => <InventoryPage data={data} version={version} reload={() => setVersion((n) => n + 1)} />}</Loading>
}
