import { useState } from 'react'
import { api, dt, num } from '../../api'
import Icon from '../../components/Icon'
import Popover from '../../components/Popover'
import { SITES, age } from './common'

/** One slim bar: how fresh the prices are, each shop's coverage, sharing, and the full refresh. It opens up only while a full refresh runs. */
export default function StatusBar({ st, onChange, onReview }) {
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const { job, last_run: last } = st
  const sh = st.sharing || {}
  const full = job.running && !job.product
  const call = async (what, path, params, text) => {
    setBusy(what); setErr(''); setMsg('')
    try {
      const r = await api(path, { method: 'POST', params })
      if (text) setMsg(text(r))
    } catch (e) { setErr(e.message) }
    setBusy(''); onChange()
  }
  const refresh = (params) => {  // shared: ask before repeating a refresh someone finished a short while ago
    const hours = last?.finished_at ? (Date.now() - new Date(last.finished_at).getTime()) / 36e5 : null
    if (sh.enabled && last?.status?.startsWith('done') && hours != null && hours < 6 && !window.confirm(`Prices were refreshed ${age(last.finished_at)}${last.host ? ` by ${last.host}` : ''}. Refresh again?`)) return
    call('refresh', '/prices/refresh', params)
  }
  const upload = () => {
    if (!window.confirm(`Send this computer’s earlier price history to Supabase (${num(sh.history)} readings and ${num(sh.history_matches)} matches)? Everyone with the shared key will see it. The key cannot delete it afterwards.`)) return
    call('upload', '/prices/upload', undefined, (r) => `Uploaded ${num(r.readings)} readings and ${num(r.matches)} matches${r.kept_theirs ? ` (${num(r.kept_theirs)} matches already had a newer or personal decision there)` : ''}.`)
  }
  const when = last ? last.finished_at || last.started_at : null
  const clean = !last || last.status === 'done'
  const title = job.running ? (job.product ? 'Refreshing one product' : 'Refreshing all prices') : when ? `Prices updated ${age(when)}` : 'No prices yet'
  const sub = job.running ? (job.product ? job.product.name : `Started ${dt(job.started)} · you can keep using the dashboard`)
    : when ? `Last full refresh ${dt(when)}${last.host ? ` by ${last.host}` : ''}${clean ? '' : ` · ${last.status}`}` : 'Use Refresh all prices to collect the first readings.'
  const others = sh.holder && !job.running
  return (
    <section className="card pi-bar" aria-label="Competitor prices">
      <div className="pi-bar-row">
        <div className="pi-bar-title">
          <i className={`pi-dot ${job.running ? 'running' : clean && when ? 'ok' : 'warn'}`} />
          <div>
            <b role="status">{title}</b>
            <div className="pi-sub" title={sub}>{sub}</div>
          </div>
        </div>
        <div className="pi-shops">
          {SITES.map(([k, label]) => {
            const s = st.sites[k] || {}
            return (
              <div key={k} className="pi-shop" title={`${label}: ${num(s.matched)} matched · ${num(s.review)} to review · ${num(s.not_found)} not available`}>
                <b>{label}</b>
                <span>{num(s.matched)} matched</span>
                {s.review > 0 && <button type="button" className="pi-link" onClick={() => onReview({ site: k, status: 'review' })}>{num(s.review)} to review</button>}
              </div>
            )
          })}
        </div>
        <div className="pi-bar-actions">
          {sh.enabled && (
            <button type="button" className="btn small" disabled={!!busy} onClick={() => call('sync', '/prices/sync', undefined, (r) => (r.ok === false ? r.error : ''))}
              title={`Shared through Supabase. This computer is “${sh.me}”. ${sh.last_sync ? `Last sync ${dt(sh.last_sync)}.` : 'Waiting for the first sync.'}`}>
              {busy === 'sync' ? 'Syncing…' : `Sync${sh.waiting ? ` (${num(sh.waiting)} waiting)` : ''}`}
            </button>
          )}
          {job.running ? <button type="button" className="btn danger" onClick={() => call('stop', '/prices/stop')} disabled={!!busy || job.stop}>{job.stop ? 'Stopping…' : 'Stop'}</button>
            : <button type="button" className="btn primary" onClick={() => refresh()} disabled={!!busy || st.needs_pull} title="Read every product on every shop (usually 15–20 minutes)">Refresh all prices</button>}
          <Popover width={300} label="More price actions" trigger={({ open, toggle }) => (
            <button type="button" className="pi-iconbtn" onClick={toggle} aria-expanded={open} aria-label="More price actions" title="More"><Icon name="chevron" size={18} /></button>
          )}>
            {(close) => (
              <div className="pi-menu">
                <button type="button" className="btn" disabled={job.running || !!busy || st.needs_pull} onClick={() => { close(); refresh({ recheck: true }) }}>Search again + refresh</button>
                <p>Refreshes all prices and also searches again for everything not available or waiting for review. Your own decisions are kept.</p>
                <p>Regular prices on Nykaa, Tira, Purplle and Myntra. Report dates apply to Roopsee activity only.</p>
                <p>{sh.enabled ? `Shared through Supabase · this computer is “${sh.me}”${sh.last_sync ? ` · last sync ${dt(sh.last_sync)}` : ''}` : 'Prices are kept on this computer only. To share them, see docs/price-sync.md.'}</p>
              </div>
            )}
          </Popover>
        </div>
      </div>
      {full && (
        <div className="pi-progress-row">
          {SITES.map(([k, label]) => {
            const p = job.sites?.[k]
            if (!p) return null
            return (
              <div key={k}>
                <div className="pi-progress-head"><b>{label}</b><span>{p.phase}</span></div>
                <div className="pi-progress" role="progressbar" aria-label={`${label} progress`} aria-valuemin={0} aria-valuemax={p.total || 0} aria-valuenow={p.done || 0}><i style={{ width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%` }} /></div>
                <div className="pi-sub">{num(p.done)} / {num(p.total)} · {num(p.ok)} read{p.failed ? ` · ${num(p.failed)} failed` : ''}</div>
                {p.error && <div className="pi-sub bad">{p.error}</div>}
              </div>
            )
          })}
        </div>
      )}
      {st.needs_pull && <div className="banner err">The product sheet was pulled by an older version. Use <b>Refresh dashboard</b>, then refresh the prices.</div>}
      {err && <div className="banner err" role="alert">{err}</div>}
      {!job.running && !clean && last.message && <div className="banner">{last.message}</div>}
      {others && <div className="banner"><b>{sh.holder}</b>&nbsp;is refreshing prices{sh.holder_since ? ` since ${dt(sh.holder_since)}` : ''}. Press Sync to see their results.</div>}
      {sh.error && <div className="banner err">{sh.error}</div>}
      {(sh.history > 0 || sh.history_matches > 0) && <div><button type="button" className="btn small" disabled={!!busy || job.running} onClick={upload}>{busy === 'upload' ? 'Uploading…' : `Upload this computer’s history (${num(sh.history)} readings)`}</button></div>}
      {msg && <div className="pi-sub" role="status">{msg}</div>}
    </section>
  )
}
