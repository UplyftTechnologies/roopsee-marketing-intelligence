import Icon from '../../components/Icon'
import Popover from '../../components/Popover'
import { dt, num } from '../../api'
import { age } from '../prices/common'
import { statusOf } from './Review'

/** One slim bar, like Price intelligence: how fresh the prices are, each shop's coverage, sharing, and the full refresh. */
export default function StatusBar({ data, busy, send, onReview }) {
  const { job, sharing, sites, updated, rows } = data
  const running = job.running
  const full = running && !job.product
  const title = running ? (job.product ? 'Refreshing one product' : 'Refreshing all prices') : updated ? `Prices updated ${age(updated)}` : 'No prices yet'
  const sub = running ? 'You can keep using the dashboard' : updated ? `Last read ${dt(updated)}` : 'Use Refresh all prices to collect the first readings.'
  const failed = Object.entries(job.sites).filter(([, s]) => s.error)
  return (
    <section className="card pi-bar" aria-label="Procurement prices">
      <div className="pi-bar-row">
        <div className="pi-bar-title">
          <i className={`pi-dot ${running ? 'running' : updated && !failed.length ? 'ok' : 'warn'}`} />
          <div>
            <b role="status">{title}</b>
            <div className="pi-sub">{sub}</div>
          </div>
        </div>
        <div className="pi-shops">
          {Object.entries(sites).map(([k, label]) => {
            const states = rows.map((r) => statusOf(r, k))
            const review = states.filter((s) => s === 'review').length
            return (
              <div key={k} className="pi-shop">
                <b>{label}</b>
                <span>{num(states.filter((s) => s === 'matched').length)} matched</span>
                {review > 0 && <button type="button" className="pi-link" onClick={() => onReview(k)}>{num(review)} to review</button>}
              </div>
            )
          })}
        </div>
        <div className="pi-bar-actions">
          {sharing.enabled && !sharing.needs_sql && (
            <button type="button" className="btn small" disabled={busy || running} onClick={() => send(['/procurement/sync'])}
              title={sharing.last_sync ? `Shared with your team. Last sync ${dt(sharing.last_sync)}.` : 'Shared with your team'}>Sync</button>
          )}
          {running
            ? <button type="button" className="btn danger" disabled={job.stop} onClick={() => send(['/procurement/stop'])}>{job.stop ? 'Stopping…' : 'Stop'}</button>
            : <button type="button" className="btn primary" disabled={busy} onClick={() => send(['/procurement/refresh'])} title="Read the saved links again and look for new products">Refresh all prices</button>}
          <Popover width={300} label="More price actions" trigger={({ open, toggle }) => (
            <button type="button" className="pi-iconbtn" onClick={toggle} aria-expanded={open} aria-label="More price actions" title="More"><Icon name="chevron" size={18} /></button>
          )}>
            {(close) => (
              <div className="pi-menu">
                <button type="button" className="btn" disabled={running || busy} onClick={() => { close(); send(['/procurement/refresh', { params: { recheck: true } }]) }}>Search again + refresh</button>
                <p>Refreshes all prices and also searches again for everything not found or waiting for review. Your own decisions are kept.</p>
                <p>{sharing.enabled ? 'Shared with your team through Supabase.' : 'Prices are kept on this computer only. To share them, see docs/procurement-sync.md.'}</p>
              </div>
            )}
          </Popover>
        </div>
      </div>
      {full && (
        <div className="pi-progress-row">
          {Object.entries(job.sites).map(([k, p]) => (
            <div key={k}>
              <div className="pi-progress-head"><b>{sites[k]}</b></div>
              <div className="pi-progress" role="progressbar" aria-label={`${sites[k]} progress`} aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}><i style={{ width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%` }} /></div>
              <div className="pi-sub">{num(p.done)} / {num(p.total)}{p.failed ? ` · ${num(p.failed)} failed` : ''}</div>
            </div>
          ))}
        </div>
      )}
      {failed.map(([k, s]) => <div key={k} className="banner err">{sites[k]}: {s.error}</div>)}
      {sharing.needs_sql && <div className="banner">Team sharing is not set up yet: run docs/procurement-sync.sql in Supabase.</div>}
      {sharing.error && <div className="banner err">{sharing.error}</div>}
    </section>
  )
}
