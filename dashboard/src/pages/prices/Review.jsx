import { useEffect, useRef, useState } from 'react'
import { api, inr, num, pct, useApi, usePersisted } from '../../api'
import { Card, Chips, Loading, Search } from '../../ui'
import { COLOR, RefreshButton, SITES, Thumb, diffText, looksBundled, slugName } from './common'

const STATUSES = [{ value: 'review', label: 'To review' }, { value: 'none', label: 'Not found' }, { value: 'rejected', label: 'Rejected' }, { value: 'matched', label: 'Matched' }]
const HELP = {
  review: 'Compare the size and variant before confirming a suggested link.',
  none: 'Paste a product link if this retailer carries the matching size and variant.',
  matched: 'Check the saved link or replace it with the correct product page.',
  rejected: 'Paste the correct link or let the next price refresh look again.',
}
const METHOD = { sheet: 'Catalog link', you: 'Manual match', barcode: 'Same barcode' }

const shownCandidates = (r, status) => (r.candidates || []).filter((c) => c.page_name || status === 'review').slice(0, 3)
/** The first suggestion is safe to confirm in bulk: same size, a close name, and nothing doubtful about the page. */
const sure = (r) => {
  const c = r.candidates?.[0]
  return c && !c.note && c.page_name && c.score >= 0.85 && (c.page_size || c.size) === 'same' && !looksBundled(r.name, `${c.page_name} ${c.url}`)
}

function Candidate({ r, c, status, disabled, act }) {
  const size = c.page_size || c.size || 'unknown'
  return (
    <div className="pi-cand">
      <div className="pi-cand-main">
        <a href={c.url} target="_blank" rel="noreferrer noopener">{c.page_name || slugName(c.url)} ↗</a>
        <div className="pi-tags">
          <span className="pi-tag">{pct(c.score, 0)} name match</span>
          <span className={`pi-tag${size === 'same' ? ' good' : size === 'different' ? ' bad' : ''}`}>Size {size}</span>
          {looksBundled(r.name, `${c.page_name || ''} ${c.url}`) && <span className="pi-tag warn">Combo or multi-pack?</span>}
          {c.note && <span className="pi-tag warn">{c.note}</span>}
        </div>
      </div>
      <div className="pi-cand-price">{c.price ? <><b>{inr(c.price)}</b><span className="pi-sub">ours: {diffText(r.our_price, c.price)}</span></> : <span className="pi-sub">price not read</span>}</div>
      {status !== 'rejected' && (
        <div className="pi-cand-actions">
          <button type="button" className="btn small primary" disabled={disabled} onClick={() => act(r, 'confirm', c.url)}>Same product</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => act(r, 'reject', c.url)}>Not it</button>
        </div>
      )}
    </div>
  )
}

export default function Review({ onChange, shared, target, products, offers }) {
  const [site, setSite] = usePersisted('prices.review.site', target?.site || '', !!target)
  const [status, setStatus] = usePersisted('prices.review.status', target?.status || 'review', !!target)
  const [search, setSearch] = usePersisted('prices.review.search', target?.productId || '', !!target)
  const [rev, setRev] = useState(0)
  const [paste, setPaste] = useState({})
  const [editing, setEditing] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState(null)
  const s = useApi('/prices/review', { site: site || undefined, status, rev, offers }, { scoped: false })
  // arriving for a product without a price: it may be "not found", "rejected" or "matched", so look through them for it
  const hunting = useRef(!!target?.productId && target.status === 'none')
  useEffect(() => {
    if (!hunting.current || s.loading || !s.data) return
    const next = { none: 'rejected', rejected: 'matched' }[status]
    if (s.data.rows.some((r) => r.product_id === target.productId) || !next) hunting.current = false
    else setStatus(next)
  }, [s.data, s.loading]) // eslint-disable-line react-hooks/exhaustive-deps

  const disabled = !!busy || s.loading
  const refresh = () => { setRev((x) => x + 1); onChange() }
  const send = (r, action, url) => api('/prices/match', {
    method: 'POST', body: { product_id: r.product_id, site: r.site, action, url, version: r.version },
  })
  const act = async (r, action, url) => {
    if (disabled) return
    const key = `${r.product_id}|${r.site}`
    setBusy(key)
    setErr('')
    setSaved(null)
    try {
      await send(r, action, url)
      const link = action === 'link' || action === 'confirm'
      setSaved({
        text: `${link ? 'Match' : 'Decision'} ${shared ? 'saved and synced' : 'saved locally'}${link ? '. Refresh the product to read its price.' : '.'}`,
        productId: link ? r.product_id : null, name: r.name,
      })
      setPaste((current) => ({ ...current, [key]: '' }))
      setEditing('')
    } catch (error) { setErr(error.message) }
    finally { setBusy(''); refresh() }
  }
  const confirmAll = async (list) => {
    if (disabled || !window.confirm(`Confirm the first suggestion for ${list.length} shown products with the same size and a name match of 85% or more?`)) return
    setBusy('batch')
    setErr('')
    setSaved(null)
    let completed = 0
    try {
      for (const r of list) {
        await send(r, 'confirm', r.candidates[0].url)
        completed += 1
      }
      setSaved({ text: `${num(completed)} matches ${shared ? 'saved and synced' : 'saved locally'}. Refresh all prices, or each product, to read them.` })
    } catch (error) { setErr(`${completed ? `${num(completed)} matches saved. ` : ''}${error.message}`) }
    finally { setBusy(''); refresh() }
  }
  const needle = search.trim().toLowerCase()
  const rows = s.data?.rows || []
  const shown = rows.filter((r) => !needle || [r.name, r.brand, r.product_id, r.matched_name, r.url].some((value) => value?.toLowerCase().includes(needle)))
  const strong = status === 'review' ? shown.filter(sure) : []
  const choose = (set) => (v) => { hunting.current = false; set(v) }
  return (
    <>
      <div className="pi-filters">
        <Chips value={status} onChange={choose(setStatus)} options={STATUSES} />
        <div className="pi-filter-row">
          <Search value={search} onChange={setSearch} placeholder="Search matches by product, brand or SKU" />
          <select className="field" value={site} onChange={(e) => choose(setSite)(e.target.value)} aria-label="Retailer">
            <option value="">All retailers</option>
            {SITES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          {search && <button type="button" className="pi-link" onClick={() => setSearch('')}>Clear search</button>}
        </div>
      </div>
      {err && <div className="banner err" role="alert">{err}</div>}
      {saved && <div className="banner" role="status"><span>{saved.text}</span>{saved.productId && <RefreshButton productId={saved.productId} name={saved.name} label />}</div>}
      <Loading state={s}>
        {() => (
          <Card right={strong.length > 0 ? <button type="button" className="btn small" disabled={disabled} onClick={() => confirmAll(strong)}>{busy === 'batch' ? 'Saving…' : `Confirm ${num(strong.length)} strong matches`}</button> : null}
            title={`${num(shown.length)} of ${num(rows.length)} retailer matches`} sub={HELP[status]}>
            {shown.length === 0 ? <div className="empty">No matches in this view. Try another status, retailer or search term.</div> : (
              <div className="pi-matches" aria-busy={s.loading || !!busy}>
                {shown.map((r) => {
                  const key = `${r.product_id}|${r.site}`
                  const matched = status === 'matched'
                  const list = matched ? [] : shownCandidates(r, status)
                  const editingThis = editing === key
                  const form = editingThis || (!matched && !list.length)
                  const open = () => { setEditing(key); setPaste((current) => ({ ...current, [key]: current[key] || (matched ? r.url || '' : '') })) }
                  return (
                    <article key={key} className="pi-match">
                      <div className="pi-match-ours">
                        <Thumb image={products.get(r.product_id)?.image} size={48} />
                        <div>
                          <b>{r.name}</b>
                          <div className="pi-sub">{[r.brand, r.size || 'Size unavailable'].filter(Boolean).join(' · ')}</div>
                          <div className="pi-match-price">Our price <b>{inr(r.our_price)}</b></div>
                          <div className="pi-sub mono">{r.product_id}</div>
                        </div>
                      </div>
                      <div className="pi-match-theirs">
                        <div className="pi-shopcard-head"><i style={{ background: COLOR[r.site] }} /><b>{r.site_label}</b></div>
                        {matched && (
                          <div className="pi-cand">
                            <div className="pi-cand-main">
                              <a href={r.url} target="_blank" rel="noreferrer noopener">{r.matched_name || slugName(r.url)} ↗</a>
                              <div className="pi-tags">
                                <span className="pi-tag">{METHOD[r.method] || `Name and size (${pct(r.confidence, 0)})`}</span>
                                {r.updated_by && <span className="pi-tag">Updated by {r.updated_by}</span>}
                                {looksBundled(r.name, `${r.matched_name || ''} ${r.url}`) && <span className="pi-tag warn">Combo or multi-pack?</span>}
                              </div>
                            </div>
                            <div className="pi-cand-price">{products.get(r.product_id)?.sites[r.site]?.price != null
                              ? <><b>{inr(products.get(r.product_id).sites[r.site].price)}</b><span className="pi-sub">ours: {diffText(r.our_price, products.get(r.product_id).sites[r.site].price)}</span></>
                              : <span className="pi-sub">no price read</span>}</div>
                            <div className="pi-cand-actions">
                              <button type="button" className="btn small" disabled={disabled} onClick={open}>Update link</button>
                              <button type="button" className="btn small" disabled={disabled} onClick={() => act(r, 'reject', r.url)}>Not this product</button>
                            </div>
                          </div>
                        )}
                        {list.map((c) => <Candidate key={c.url} r={r} c={c} status={status} disabled={disabled} act={act} />)}
                        {form && (
                          <form className="pi-paste" onSubmit={(e) => { e.preventDefault(); if (paste[key]?.trim()) act(r, 'link', paste[key].trim()) }}>
                            <input className="field" type="text" inputMode="url" aria-label={`${r.site_label} product link for ${r.name}`} autoFocus={editingThis}
                              placeholder={`Paste the ${r.site_label} product link…`} value={paste[key] || ''} onChange={(e) => setPaste({ ...paste, [key]: e.target.value })} />
                            <button type="submit" className="btn small" disabled={disabled || !paste[key]?.trim()}>{busy === key ? 'Saving…' : 'Use this link'}</button>
                            {editingThis && <button type="button" className="btn small" disabled={disabled} onClick={() => setEditing('')}>Cancel</button>}
                          </form>
                        )}
                        {!matched && (
                          <div className="pi-match-foot">
                            {!form && <button type="button" className="pi-link" disabled={disabled} onClick={open}>Paste a different link</button>}
                            {status !== 'rejected' && <button type="button" className="pi-link" disabled={disabled} onClick={() => act(r, 'notsold')}>Not sold here</button>}
                            {status === 'rejected' && <button type="button" className="pi-link" disabled={disabled} onClick={() => act(r, 'clear')}>Look again</button>}
                          </div>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </Card>
        )}
      </Loading>
    </>
  )
}
