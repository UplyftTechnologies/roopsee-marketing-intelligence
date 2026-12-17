import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, inr, num } from '../api'
import { Badge } from '../ui'

const readFile = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).split(',', 2)[1] || '')
  r.onerror = () => reject(new Error('The file could not be read.'))
  r.readAsDataURL(file)
})
const money = (v) => (v == null ? '–' : inr(v))
const brandText = (v) => v || '–'
const when = (s) => (s ? new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '')

function Status({ status, onUndo, busy }) {
  if (!status) return null
  return (
    <div className="sr-status">
      <span>{status.products ? `${num(status.products)} products have sourcing values` : 'No sourcing values saved yet'}
        {status.last_import ? ` · last import: ${status.last_import.file}, ${when(status.last_import.saved_at)} (${num(status.last_import.products)} products)` : ''}</span>
      {status.last_import && <button type="button" className="btn small" disabled={busy} onClick={onUndo}>Undo last import</button>}
    </div>
  )
}

function Choose({ item, pick, setPick }) {
  const name = `pick-${item.product_id}`
  return (
    <div className="sr-item">
      <div><b>{item.name}</b> <span className="muted mono">{item.product_id}</span>{item.existing && <span className="muted"> · now {money(item.existing.source_mrp)} / {money(item.existing.sourcing_pp)} / {brandText(item.existing.brand_sourcing)}</span>}</div>
      {item.options.map((o) => (
        <label key={o.i} className="sr-opt">
          <input type="radio" name={name} checked={pick === o.i} onChange={() => setPick(item.product_id, o.i)} />
          <span><b>Source MRP {money(o.source_mrp)}</b> · <b>Sourcing price pp {money(o.sourcing_pp)}</b> · <b>Brand Sourcing {brandText(o.brand_sourcing)}</b>
            <span className="muted"> · from {o.rows.map((r) => `${r.uid}${r.date ? ` (${r.date})` : ''}`).join(', ')}</span></span>
        </label>
      ))}
      <label className="sr-opt"><input type="radio" name={name} checked={pick === undefined} onChange={() => setPick(item.product_id, undefined)} /><span className="muted">Don't change this product</span></label>
    </div>
  )
}

function Attention({ a, catalog, setMap, brand }) {
  const [text, setText] = useState('')
  const ids = new Set(catalog.map((c) => c.product_id))
  const choice = a.choice
  return (
    <div className="sr-item">
      <div><b className="mono">{a.uid}</b> <span className="muted">{[a.brand, a.name].filter(Boolean).join(' · ')}</span></div>
      <div className="muted" style={{ fontSize: 12.5 }}>{a.rows.map((r, i) => <span key={i}>{i ? ' · ' : ''}{r.source_mrp != null || r.sourcing_pp != null ? `Source MRP ${money(r.source_mrp)}, Sourcing price pp ${money(r.sourcing_pp)}` : ''}{r.brand_sourcing ? `${r.source_mrp != null || r.sourcing_pp != null ? ', ' : ''}Brand Sourcing ${r.brand_sourcing}` : ''}{r.date ? ` (${r.date})` : ''}</span>)}</div>
      <div className="sr-actions">
        {a.alternatives.map((s) => <button key={s.product_id} type="button" className={`chip${choice === s.product_id ? ' on' : ''}`} onClick={() => setMap(a.uid, s.product_id)} title={s.name}>Use {s.product_id}</button>)}
        <input className="field" list="sr-products" value={text} placeholder={brand ? 'or type a brand' : 'or type a product id'} aria-label={`${brand ? 'Brand' : 'Product'} for ${a.uid}`}
          onChange={(e) => { setText(e.target.value); if (ids.has(e.target.value)) setMap(a.uid, e.target.value) }} />
        <button type="button" className={`chip${choice === 'skip' ? ' on' : ''}`} onClick={() => setMap(a.uid, null)}>Skip</button>
        {choice && choice !== 'skip' && <Badge tone="good">→ {choice}{a.remembered ? ' (remembered)' : ''}</Badge>}
        {choice === 'skip' && <Badge>skipped{a.remembered ? ' (remembered)' : ''}</Badge>}
      </div>
      {a.alternatives[0] && !choice && <div className="muted" style={{ fontSize: 12 }}>Nearest in the product sheet: {brand ? a.alternatives[0].product_id : a.alternatives[0].name} (a suggestion only, check it is the same {brand ? 'brand' : 'product'})</div>}
    </div>
  )
}

/** Fill Source MRP and Sourcing price pp from a sheet: pick the file, look at what it would do, decide the open items, save. Nothing is saved before "Save". */
export default function SourcingImport({ onClose, onSaved }) {
  const [file, setFile] = useState(null)       // { name, data }
  const [pv, setPv] = useState(null)
  const [mapping, setMapping] = useState({})
  const [picks, setPicks] = useState({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [result, setResult] = useState(null)
  const [status, setStatus] = useState(null)

  const loadStatus = useCallback(() => api('/inventory/sourcing/status').then(setStatus).catch(() => {}), [])
  useEffect(() => { loadStatus() }, [loadStatus])
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])

  const look = useCallback(async (f, m) => {
    setBusy(true)
    setErr('')
    try { setPv(await api('/inventory/sourcing/preview', { method: 'POST', body: { file: f.name, data: f.data, mapping: m } })) } catch (e) { setErr(e.message); setPv(null) } finally { setBusy(false) }
  }, [])
  const choose = async (e) => {
    const f = e.target.files?.[0]
    if (!f) return
    try {
      const next = { name: f.name, data: await readFile(f) }
      setFile(next); setMapping({}); setPicks({}); setResult(null)
      look(next, {})
    } catch (x) { setErr(x.message) }
  }
  const setMap = (uid, product) => { const m = { ...mapping, [uid]: product }; setMapping(m); look(file, m) }
  const setPick = (pid, i) => setPicks((p) => { const n = { ...p }; if (i === undefined) delete n[pid]; else n[pid] = i; return n })
  const live = pv ? pv.ready.filter((x) => x.change !== 'same').length + pv.choose.filter((x) => picks[x.product_id] !== undefined).length : 0
  const save = async () => {
    setBusy(true)
    setErr('')
    try {
      setResult(await api('/inventory/sourcing/apply', { method: 'POST', body: { file: file.name, data: file.data, mapping, picks } }))
      onSaved()
      loadStatus()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const undo = async () => {
    if (!window.confirm('Put back the values the last import changed?')) return
    setBusy(true)
    try { setStatus(await api('/inventory/sourcing/undo', { method: 'POST' })); onSaved() } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  return createPortal(
    <div className="lv-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card lv-modal sr-modal" role="dialog" aria-modal="true" aria-label="Import sourcing sheet">
        <div className="row-between" style={{ gap: 12, alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: 17 }}><b>Import sourcing sheet</b></div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>Fills Source MRP, Sourcing price pp and Brand Sourcing from the sheet's Product UID. A .csv or .xlsx file. A blank cell never removes a saved value.</div>
          </div>
          <button type="button" className="btn small" onClick={onClose}>Close</button>
        </div>
        <Status status={status} onUndo={undo} busy={busy} />
        <div className="sr-body">
          <input type="file" accept=".csv,.xlsx,.xlsm,text/csv" onChange={choose} aria-label="Sourcing sheet file" />
          {busy && <span className="muted"> Working…</span>}
          {err && <div className="banner err" role="alert">{err}</div>}
          {result && (
            <div className="banner" role="status">Saved {num(result.saved)} products ({num(result.added)} new, {num(result.changed)} updated).
              {result.not_picked ? ` ${num(result.not_picked)} with different values were left out: pick a row for them and save again.` : ''}
              {result.needs_attention ? ` ${num(result.needs_attention)} codes in the sheet still need a product or a skip.` : ''}</div>
          )}
          {pv && (
            <>
              <div className="sr-sum">
                <b>{num(pv.rows)} rows</b> · {num(pv.counts.products)} products matched
                {pv.counts.trimmed_rows ? ` (${num(pv.counts.trimmed_rows)} codes matched after trimming the last number)` : ''}
                {' '}· new {num(pv.counts.new)} · changed {num(pv.counts.changed)} · same {num(pv.counts.same)} · to choose {num(pv.counts.choose)} · needs attention {num(pv.counts.attention)}
                {pv.bad_numbers ? ` · ${num(pv.bad_numbers)} values were not numbers and were left blank` : ''}
                {pv.mode === 'brand' ? ` · keyed by brand: each value goes to every product of that brand${pv.ignored.length ? ` (${pv.ignored.join(', ')} ignored)` : ''}` : ''}
              </div>
              {pv.choose.length > 0 && (
                <section><h4>Choose a row ({pv.choose.length})</h4><div className="muted sr-note">These products appear on several rows with different values. Nothing is saved for them until you pick one.</div>
                  {pv.choose.map((x) => <Choose key={x.product_id} item={x} pick={picks[x.product_id]} setPick={setPick} />)}</section>
              )}
              {pv.attention.length > 0 && (
                <section><h4>Needs your attention ({pv.attention.length})</h4><div className="muted sr-note">{pv.mode === 'brand' ? 'These brands are not in the product sheet. Pick the brand they mean, or skip them.' : 'These codes are not in the product sheet. Pick the product they belong to, or skip them.'} Your choice is remembered.</div>
                  {pv.attention.map((a) => <Attention key={a.uid} a={a} catalog={pv.catalog} setMap={setMap} brand={pv.mode === 'brand'} />)}
                  <datalist id="sr-products">{pv.catalog.map((c) => <option key={c.product_id} value={c.product_id}>{c.name}</option>)}</datalist></section>
              )}
              {pv.ready.length > 0 && (
                <details><summary><b>Ready ({pv.ready.length})</b> <span className="muted">· one value per product, saved as shown</span></summary>
                  <table className="sr-table"><thead><tr><th>Product</th><th>Source MRP</th><th>Sourcing price pp</th><th>Brand Sourcing</th><th></th></tr></thead>
                    <tbody>{pv.ready.map((x) => (
                      <tr key={x.product_id}><td>{x.name} <span className="muted mono">{x.product_id}</span>{x.trimmed.length > 0 && <span className="muted"> · from {x.trimmed.length} code{x.trimmed.length > 1 ? 's' : ''} with an extra number</span>}</td>
                        <td>{x.existing && x.change === 'changed' ? <><s className="muted">{money(x.existing.source_mrp)}</s> </> : null}{money(x.new.source_mrp)}</td>
                        <td>{x.existing && x.change === 'changed' ? <><s className="muted">{money(x.existing.sourcing_pp)}</s> </> : null}{money(x.new.sourcing_pp)}</td>
                        <td>{x.existing && x.change === 'changed' && x.existing.brand_sourcing !== x.new.brand_sourcing ? <><s className="muted">{brandText(x.existing.brand_sourcing)}</s> </> : null}{brandText(x.new.brand_sourcing)}</td>
                        <td><Badge tone={x.change === 'new' ? 'good' : x.change === 'changed' ? 'warn' : ''}>{x.change}</Badge></td></tr>))}</tbody></table></details>
              )}
            </>
          )}
        </div>
        <div className="row-between sr-foot">
          <span className="muted">{pv ? `${num(live)} product${live === 1 ? '' : 's'} will be saved` : 'Choose a file to see what it would do. Nothing is saved until you press Save.'}</span>
          <span><button type="button" className="btn" onClick={onClose}>Close</button> <button type="button" className="btn primary" disabled={busy || !pv || !live} onClick={save}>Save {live ? num(live) : ''}</button></span>
        </div>
      </div>
    </div>, document.body)
}
