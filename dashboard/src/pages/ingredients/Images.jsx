import { useEffect, useMemo, useState } from 'react'
import { api, num, useApi, usePersisted } from '../../api'
import { Card, Chips, ExportBtn, Loading, Pager } from '../../ui'
import Viewer, { cleanText } from './Viewer'

const PAGE = 48  // pictures
const JOBS = [['quality', 'Check picture quality'], ['text', 'Read text in pictures']]
const SHOW = [{ value: 'all', label: 'All' }, { value: 'flagged', label: 'Flagged' }, { value: 'text', label: 'With text' }]

function Jobs({ jobs, reload }) {
  const [error, setError] = useState('')
  const running = Object.values(jobs).some((j) => j.running)
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(reload, 5000)
    return () => clearInterval(timer)
  }, [running]) // eslint-disable-line react-hooks/exhaustive-deps
  const start = async (job) => {
    setError('')
    try { await api('/ingredients/images/run', { method: 'POST', params: { job } }); reload() } catch (e) { setError(e.message) }
  }
  return (
    <div className="ing-jobs">
      {JOBS.map(([job, label]) => {
        const { running: busy, done, total, message, install } = jobs[job]
        return (
          <div key={job} className="ing-job">
            <button type="button" className="btn small" disabled={busy || Boolean(install)} onClick={() => start(job)}>{label}</button>
            {install
              ? <span className="muted">Not set up on this computer. To enable: <code>{install}</code></span>
              : busy
              ? <span role="status"><progress value={done} max={total || 1} aria-label={label} /> <span className="muted">{total ? `${Math.floor((done / total) * 100)}% · ${num(done)} of ${num(total)}` : 'Starting…'}</span></span>
              : <span className="muted" role="status">{message === 'finished' ? `Last run: ${num(done)} new` : message}</span>}
          </div>
        )
      })}
      {error && <div className="banner err" role="alert">{error}</div>}
    </div>
  )
}

function Gallery({ rows, labels, jobs, section, reload, openProduct }) {
  const [show, setShow] = usePersisted('ing.images.show', 'all')
  const [flag, setFlag] = usePersisted('ing.images.flag', '')
  const [search, setSearch] = usePersisted('ing.images.search', '')
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState(null)  // the picture in the viewer, by key: the list can change while a check runs

  const pictures = useMemo(() => rows
    .map((r) => ({ ...r, key: `${r.product_id}|${r.url}`, name: r.name || r.product_id, keys: r.flags, flags: r.flags.map((f) => labels[f]) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.position - b.position), [rows, labels])

  const needle = search.trim().toLowerCase()
  const shown = useMemo(() => pictures.filter((p) => (
    (show !== 'flagged' || p.flags.length > 0)
    && (show !== 'text' || cleanText(p.text))
    && (!flag || (flag === 'refused' ? p.status === 'refused' : p.keys.includes(flag)))
    && (!needle || `${p.name} ${p.brand} ${p.product_id} ${cleanText(p.text)}`.toLowerCase().includes(needle))
  )), [pictures, show, flag, needle])

  const start = offset < shown.length ? offset : 0
  const change = (set) => (value) => { set(value); setOffset(0) }
  const checked = rows.filter((r) => r.status !== 'not checked').length
  const flagCounts = [...Object.entries(labels), ['refused', 'Could not download']]
    .map(([key, label]) => [key, label, rows.filter((r) => (key === 'refused' ? r.status === 'refused' : r.flags.includes(key))).length])
    .filter(([key, , n]) => n || key === flag)
  const index = shown.findIndex((p) => p.key === open)

  return (
    <Card title={`${section} pictures`} sub={`${num(checked)} of ${num(rows.length)} checked · text read from ${num(rows.filter((r) => r.read).length)}. The two checks run on every section.`}
      right={<ExportBtn name="product-pictures" rows={shown} fields={[['Product', 'name'], ['Brand', 'brand'], ['Product ID', 'product_id'], ['Picture', 'url'], ['Width', 'width'], ['Height', 'height'], ['Flags', (r) => r.flags.join(', ')], ['Text', 'text']]} />}>
      <Jobs jobs={jobs} reload={reload} />
      <div className="ing-toolbar">
        <input className="field" type="search" value={search} onChange={(e) => change(setSearch)(e.target.value)} placeholder="Search picture text, product or brand" aria-label="Search pictures" />
        <Chips options={SHOW} value={show} onChange={change(setShow)} />
        <select className="field" value={flag} onChange={(e) => change(setFlag)(e.target.value)} aria-label="Problem type">
          <option value="">Any problem type</option>
          {flagCounts.map(([key, label, n]) => <option key={key} value={key}>{label} ({num(n)})</option>)}
        </select>
        <span className="muted" role="status">{num(shown.length)} pictures</span>
      </div>
      {!shown.length && <p className="muted">No pictures match. Clear the search or filters, or run a check above if none has been run yet.</p>}
      <div className="ing-images">
        {shown.slice(start, start + PAGE).map((p) => (
          <figure key={p.key} className={p.flags.length ? 'flagged' : ''}>
            <button type="button" className="ing-open" onClick={() => setOpen(p.key)} aria-label={`Enlarge ${p.name}, picture ${p.position}`}>
              <img src={p.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
              {p.flags.length > 0 && <span className="ing-warn">{p.flags.join(', ')}</span>}
            </button>
            {cleanText(p.text)
              ? <button type="button" className="btn small" onClick={() => setOpen(p.key)}>Show text</button>
              : <span className="muted">{p.read ? 'No text' : 'Not read yet'}</span>}
          </figure>
        ))}
      </div>
      <Pager total={shown.length} limit={PAGE} offset={start} setOffset={(next) => { setOffset(next); window.scrollTo({ top: 0 }) }} />
      {index >= 0 && <Viewer title={shown[index].name} pictures={shown} index={index} query={search} setIndex={(i) => setOpen(shown[i].key)}
        onClose={() => setOpen(null)} onProduct={() => openProduct(shown[index].product_id)} />}
    </Card>
  )
}

export default function Images({ section, products, openProduct }) {
  const state = useApi('/ingredients/images', {}, { scoped: false })
  const ids = useMemo(() => new Set(products.map((p) => p.id)), [products])
  return <Loading state={state}>{(data) => <Gallery {...data} rows={data.rows.filter((r) => ids.has(r.product_id))} section={section} reload={state.retry} openProduct={openProduct} />}</Loading>
}
