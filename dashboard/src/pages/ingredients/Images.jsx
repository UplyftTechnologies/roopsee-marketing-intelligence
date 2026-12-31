import { useEffect, useState } from 'react'
import { api, num, useApi, usePersisted } from '../../api'
import { Card, Chips, ExportBtn, Loading, Pager } from '../../ui'

const PAGE = 48
const JOBS = [['quality', 'Check picture quality'], ['text', 'Read text in pictures']]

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
      {JOBS.map(([job, label]) => (
        <span key={job}>
          <button type="button" className="btn" disabled={jobs[job].running} onClick={() => start(job)}>{label}</button>
          <span className="muted" role="status">
            {jobs[job].running ? ` Running ${num(jobs[job].done)} of ${num(jobs[job].total)}` : jobs[job].message === 'finished' ? ` Last run: ${num(jobs[job].done)} new` : ` ${jobs[job].message}`}
          </span>
        </span>
      ))}
      {error && <div className="banner err" role="alert">{error}</div>}
    </div>
  )
}

function Gallery({ rows, labels, jobs, reload, openProduct }) {
  const [view, setView] = usePersisted('ing.images.view', 'flagged')
  const [search, setSearch] = usePersisted('ing.images.search', '')
  const [offset, setOffset] = useState(0)
  const needle = search.trim().toLowerCase()
  const flagged = rows.filter((r) => r.flags.length)
  const views = {
    flagged: (r) => r.flags.length > 0,
    all: () => true,
    text: (r) => Boolean(r.text),
    refused: (r) => r.status === 'refused',
    ...Object.fromEntries(Object.keys(labels).map((flag) => [flag, (r) => r.flags.includes(flag)])),
  }
  const shown = rows.filter((r) => (views[view] || views.all)(r) && (!needle || `${r.text || ''} ${r.name} ${r.brand}`.toLowerCase().includes(needle)))
  const count = (key) => rows.filter(views[key]).length
  const options = [
    { value: 'flagged', label: `Flagged ${flagged.length}` },
    ...Object.entries(labels).filter(([flag]) => count(flag)).map(([value, label]) => ({ value, label: `${label} ${count(value)}` })),
    { value: 'refused', label: `Could not download ${count('refused')}` },
    { value: 'text', label: `With text ${count('text')}` },
    { value: 'all', label: `All ${rows.length}` },
  ]
  const page = shown.slice(offset < shown.length ? offset : 0, (offset < shown.length ? offset : 0) + PAGE)
  const checked = rows.filter((r) => r.status !== 'not checked').length
  return (
    <Card title="Product pictures" sub={`${num(checked)} of ${num(rows.length)} checked · text read from ${num(rows.filter((r) => r.read).length)} · “Could not download” means the server refused, not that the picture is bad.`}
      right={<ExportBtn name="product-pictures" rows={shown} fields={[['Product', 'name'], ['Brand', 'brand'], ['Product ID', 'product_id'], ['Picture', 'url'], ['Width', 'width'], ['Height', 'height'], ['Flags', (r) => r.flags.map((f) => labels[f]).join(', ')], ['Text', 'text']]} />}>
      <Jobs jobs={jobs} reload={reload} />
      <input className="field ing-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0) }} placeholder="Search the text in pictures, or a product or brand" aria-label="Search picture text" />
      <Chips options={options} value={view} onChange={(v) => { setView(v); setOffset(0) }} />
      {!shown.length && <p className="muted">No pictures here. Run a check above if none has been run yet.</p>}
      <div className="ing-images">
        {page.map((r) => (
          <figure key={`${r.product_id}|${r.url}`}>
            <a href={r.url} target="_blank" rel="noreferrer"><img src={r.url} alt={`${r.name}, picture ${r.position}`} loading="lazy" referrerPolicy="no-referrer" /></a>
            <figcaption>
              <button type="button" onClick={() => openProduct(r.product_id)}>{r.name}</button>
              <span className="muted">#{r.position}{r.width ? ` · ${r.width}×${r.height}` : ''}</span>
              <span>{r.flags.map((f) => <span key={f} className="ing-flag">{labels[f]}</span>)}{(r.status === 'broken' || r.status === 'refused') && <small className="muted"> {r.note}</small>}</span>
              {r.text && <details><summary>Text in picture</summary><pre>{r.text}</pre></details>}
            </figcaption>
          </figure>
        ))}
      </div>
      <Pager total={shown.length} limit={PAGE} offset={offset < shown.length ? offset : 0} setOffset={setOffset} />
    </Card>
  )
}

export default function Images({ openProduct }) {
  const state = useApi('/ingredients/images', {}, { scoped: false })
  return <Loading state={state}>{(data) => <Gallery {...data} reload={state.retry} openProduct={openProduct} />}</Loading>
}
