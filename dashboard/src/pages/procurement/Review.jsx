import { useEffect, useState } from 'react'
import { inr, num, pct } from '../../api'
import { Card, Chips, Search } from '../../ui'
import { Thumb } from '../prices/common'
import RefreshProduct from './Refresh'
import '../Prices.css'

/** Product match review for Procurement, laid out like the one in Price intelligence. One entry per product and shop. */
const STATUSES = [{ value: 'review', label: 'To review' }, { value: 'none', label: 'Not found' }, { value: 'rejected', label: 'Rejected' }, { value: 'matched', label: 'Matched' }]
const HELP = {
  review: 'Unconfirmed matches. Open the link, compare the size and variant, then confirm or reject it.',
  none: 'Paste a product link if this shop carries the matching size and variant.',
  matched: 'Check the saved link or replace it with the correct product page.',
  rejected: 'Paste the correct link, or press Look again.',
}
const STEP = 50

export const statusOf = (r, site) => {
  const v = r.sites[site]
  if (v) return v.sure ? 'matched' : 'review'
  const d = r.decisions[site]
  return d && (d.pin === 'none' || d.rejected?.length) ? 'rejected' : 'none'
}

export default function Review({ rows, sites, act, busy, search, setSearch }) {
  // arriving from one product: open the view that has something for it
  const [status, setStatus] = useState(() => {
    const r = rows.find((x) => x.product_id === search)
    if (!r) return 'review'
    const found = Object.keys(sites).map((k) => statusOf(r, k))
    return ['review', 'matched', 'rejected'].find((s) => found.includes(s)) || 'none'
  })
  const [site, setSite] = useState('')
  const [paste, setPaste] = useState({})
  const [editing, setEditing] = useState('')
  const [count, setCount] = useState(STEP)
  useEffect(() => setCount(STEP), [status, site, search])

  const needle = search.trim().toLowerCase()
  const all = rows.flatMap((r) => Object.keys(sites).filter((k) => !site || k === site).map((k) => ({ r, k, state: statusOf(r, k) })))
    .filter(({ r, k }) => !needle || [r.name, r.brand, r.product_id, r.sites[k]?.name, r.sites[k]?.url].some((x) => x?.toLowerCase().includes(needle)))
  const shown = all.filter((x) => x.state === status)
  const chips = STATUSES.map((s) => ({ ...s, label: `${s.label} (${num(all.filter((x) => x.state === s.value).length)})` }))

  const use = (e, r, k, key) => {
    e.preventDefault()
    if (!paste[key]?.trim()) return
    act(r, k, 'link', paste[key].trim())
    setPaste((p) => ({ ...p, [key]: '' }))
    setEditing('')
  }

  return (
    <>
      <div className="pi-filters">
        <Chips value={status} onChange={setStatus} options={chips} />
        <div className="pi-filter-row">
          <Search value={search} onChange={setSearch} placeholder="Search matches by product, brand or SKU" />
          <select className="field" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Shop">
            <option value="">All shops</option>
            {Object.entries(sites).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          {search && <button type="button" className="pi-link" onClick={() => setSearch('')}>Clear search</button>}
        </div>
      </div>
      <Card title={`${num(shown.length)} shop matches`} sub={HELP[status]}>
        {!shown.length ? <div className="empty">No matches in this view. Try another status, shop or search term.</div> : (
          <div className="pi-matches" aria-busy={busy}>
            {shown.slice(0, count).map(({ r, k }) => {
              const key = `${r.product_id}|${k}`
              const v = r.sites[k]
              const d = r.decisions[k]
              const form = editing === key || !v
              return (
                <article key={key} className="pi-match">
                  <div className="pi-match-ours">
                    <Thumb image={r.image} size={48} />
                    <div>
                      <b>{r.name}</b>
                      <div className="pi-sub">{[r.brand, r.size || 'Size unavailable'].filter(Boolean).join(' · ')}</div>
                      <div className="pi-match-price">Our price <b>{inr(r.our_price)}</b></div>
                      <div className="pi-sub mono">{r.product_id}</div>
                      <RefreshProduct r={r} />
                    </div>
                  </div>
                  <div className="pi-match-theirs">
                    <div className="pi-shopcard-head"><b>{sites[k]}</b></div>
                    {v && (
                      <div className="pi-cand">
                        <div className="pi-cand-main">
                          <a href={v.url} target="_blank" rel="noreferrer noopener">{v.name} ↗</a>
                          <div className="pi-tags">
                            {d?.pin ? <span className="pi-tag">Manual match{d.by ? ` by ${d.by}` : ''}</span> : <span className="pi-tag">{pct(v.score, 0)} name match</span>}
                            <span className={`pi-tag${v.size_match === 'same' ? ' good' : v.size_match === 'different' ? ' bad' : ''}`}>Size {v.size_match}</span>
                            {!v.in_stock && <span className="pi-tag bad">Out of stock</span>}
                          </div>
                        </div>
                        <div className="pi-cand-price"><b>{inr(v.price)}</b></div>
                        <div className="pi-cand-actions">
                          {!v.sure && <button type="button" className="btn small primary" disabled={busy} onClick={() => act(r, k, 'confirm', v.url)}>Same product</button>}
                          <button type="button" className="btn small" disabled={busy} onClick={() => act(r, k, 'reject', v.url)}>Not it</button>
                        </div>
                      </div>
                    )}
                    {!v && d?.pin === 'none' && <div className="pi-sub">Marked as not sold here.</div>}
                    {!v && d?.pin && d.pin !== 'none' && <div className="pi-sub">Link saved, price not read yet.</div>}
                    {form && (
                      <form className="pi-paste" onSubmit={(e) => use(e, r, k, key)}>
                        <input className="field" type="text" inputMode="url" aria-label={`${sites[k]} product link for ${r.name}`} placeholder={`Paste the ${sites[k]} product link…`}
                          value={paste[key] || ''} onChange={(e) => setPaste({ ...paste, [key]: e.target.value })} />
                        <button type="submit" className="btn small" disabled={busy || !paste[key]?.trim()}>Use this link</button>
                        {editing === key && <button type="button" className="btn small" disabled={busy} onClick={() => setEditing('')}>Cancel</button>}
                      </form>
                    )}
                    <div className="pi-match-foot">
                      {!form && <button type="button" className="pi-link" disabled={busy} onClick={() => setEditing(key)}>Paste a different link</button>}
                      {d?.pin !== 'none' && <button type="button" className="pi-link" disabled={busy} onClick={() => act(r, k, 'notsold')}>Not sold here</button>}
                      {d && <button type="button" className="pi-link" disabled={busy} onClick={() => act(r, k, 'clear')}>Look again</button>}
                    </div>
                  </div>
                </article>
              )
            })}
            {count < shown.length && <button type="button" className="btn" onClick={() => setCount(count + STEP)}>Show more ({num(shown.length - count)} left)</button>}
          </div>
        )}
      </Card>
    </>
  )
}
