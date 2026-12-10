import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, dur, num, pct, tod, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Search, Skeleton, Table } from '../ui'
import { SessionEventsTable } from '../components/profile'
import FlagRow from '../components/FlagRow'
import SessionsOverTime from '../components/SessionsOverTime'

const INTERVALS = [[5, '5 seconds'], [10, '10 seconds'], [30, '30 seconds'], [60, '1 minute'], [300, '5 minutes']]  // 10 seconds is the default
const every = (s) => (s < 60 ? `${s}s` : `${s / 60}m`)
const STAGE_TONE = ['', '', 'warn', 'warn', 'warn', 'good']
const ago = (s) => (s < 60 ? `${Math.max(0, Math.round(s))}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`)
const pretty = (p) => { try { return decodeURIComponent(p || '') } catch { return p || '' } }
const title = (t) => t.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const PAGES = { '/': 'Home', '/products': 'Shop', '/shop-products': 'Shop', '/checkout': 'Checkout', '/cart': 'Cart', '/login': 'Login', '/skin-quiz': 'Skin quiz', '/order-confirm': 'Order confirmed' }
/** A page path in plain words: "/products/vitamin-c-serum" -> "Product · Vitamin C Serum". */
const pageName = (p) => {
  const x = pretty(p).replace(/\/+$/, '') || '/'
  if (PAGES[x]) return PAGES[x]
  const m = /^\/products\/(.+)$/.exec(x)
  return m ? `Product · ${title(m[1])}` : x
}
const STAGES = ['Browsing', 'Product', 'Cart', 'Checkout', 'Payment', 'Ordered']
/** Six small steps, filled up to the furthest one the visitor reached. */
const Steps = ({ n }) => (
  <span className={`lv-steps${n === 5 ? ' done' : ''}`} title={`Furthest step: ${STAGES[n]}`}>
    {STAGES.map((l, i) => <i key={l} className={i <= n ? 'on' : ''} />)}<span>{STAGES[n]}</span>
  </span>
)

/** A campaign / ad set / ad name, shortened with the full text on hover; a dash when the visit had none. */
const Name = ({ v }) => (v ? <span className="trunc" style={{ display: 'inline-block', maxWidth: 190 }} title={v}>{v}</span> : <span className="muted">–</span>)

/** Pop-up with the session's events, the same table as the Sessions page (generic name, technical name, Details, Raw data, groups and search). */
function SessionPopup({ s, onClose }) {
  const [events, setEvents] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let off = false
    api('/realtime/session', { params: { session_id: s.session_id } }).then((d) => { if (!off) setEvents(d.events) }).catch((e) => { if (!off) setErr(e.message) })
    return () => { off = true }
  }, [s.session_id])
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])
  return createPortal(
    <div className="lv-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card lv-modal" role="dialog" aria-modal="true" aria-label="Session events">
        <div className="row-between" style={{ gap: 12, alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: 17 }}><b>{s.who}</b> {s.live && <Badge tone="good">live</Badge>}</div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{[s.device, s.place, s.source].filter(Boolean).join(' · ')}</div>
          </div>
          <button type="button" className="btn small" autoFocus onClick={onClose}>Close</button>
        </div>
        <div className="lv-facts">
          <div><span>Started</span><b>{tod(s.started_at)}</b></div>
          <div><span>Time on site</span><b>{dur(s.duration_s)}</b></div>
          <div><span>Events</span><b>{num(s.events)}</b></div>
          <div className="lv-fact-wide"><span>Progress</span><Steps n={s.stage} /></div>
        </div>
        <div className="lv-tl">
          {err ? <div className="muted">{err}</div> : !events ? <div className="muted">Loading events…</div> : <SessionEventsTable events={events} />}
        </div>
      </div>
    </div>, document.body)
}

/** Real Time: today's sessions, built live from the event log. Refreshes by itself (every 10 seconds unless changed). */
export default function RealTime() {
  const [live, setLive] = usePersisted('realtime.live', true)
  const [secs, setSecs] = usePersisted('realtime.secs', 10)
  const [showInternal, setShowInternal] = usePersisted('realtime.internal', false)
  const [only, setOnly] = usePersisted('realtime.only', 'all')
  const [search, setSearch] = useState('')
  const [panel, setPanel] = usePersisted('realtime.filters.panel', false)
  const [flags, setFlags] = usePersisted('realtime.filters.flags', {})
  const [details, setDetails] = usePersisted('realtime.filters.details', {})
  const [open, setOpen] = useState(null)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [now, setNow] = useState(Date.now())
  const busy = useRef(false)
  const gotAt = useRef(Date.now())

  const load = useCallback(async (force = false) => {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    try {
      const d = await api('/realtime', { params: { include_excluded: showInternal || undefined, refresh_now: force || undefined } })
      gotAt.current = Date.now()
      setData(d)
      setErr('')
    } catch (e) { setErr(e.message) } finally { busy.current = false; setLoading(false) }
  }, [showInternal])

  useEffect(() => { load() }, [load])
  useEffect(() => {  // poll while live and the browser tab is visible
    if (!live) return undefined
    const t = setInterval(() => { if (!document.hidden) load() }, secs * 1000)
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [live, load, secs])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])

  if (!data) return err ? <div className="banner err" role="alert">Could not load live events. {err} <button type="button" className="btn small" onClick={() => load(true)}>Try again</button></div> : <Skeleton />
  const k = data.kpis
  const q = search.trim().toLowerCase()
  const setFlag = (key, state) => setFlags((old) => ({ ...old, [key]: state }))
  const setDetail = (key) => (e) => setDetails((old) => ({ ...old, [key]: e.target.value }))
  const actionKeys = [['product_view', 'Viewed a product'], ['cart', 'Added to cart'], ['checkout', 'Reached checkout'], ['pay', 'Started payment'], ['ordered', 'Ordered'], ['login', 'Known user'], ['login_now', 'Logged in this session'], ['quiz', 'Finished the quiz'], ['search', 'Searched'], ['roop', 'Opened Roop'], ['roop_asked', 'Asked Roop a question'], ['address', 'Saved an address'], ['location', 'Chose pincode / location']]
  const detailFields = [['channel', 'Channel'], ['event', 'Had event'], ['campaign', 'Campaign'], ['adset', 'Ad set'], ['ad', 'Ad'], ['ad_match', 'Ad link'], ['landing', 'Landed on product'], ['pincode', 'Pincode'], ['region', 'Browsing region'], ['city', 'Browsing city'], ['delivery_state', 'Delivery state'], ['delivery_city', 'Delivery city']]
  const flagMatch = (r, key) => {
    const state = flags[key] || 'any'
    if (state === 'any') return true
    const has = key === 'location' ? Boolean(r.pincode) : Boolean(r[key])
    return state === 'did' ? has : !has
  }
  const detailMatch = (r, key, value) => {
    if (!value?.trim()) return true
    const v = value.trim().toLowerCase()
    const actual = ({ channel: r.channel, event: r.last_event, campaign: r.campaign_id || r.campaign, adset: r.adset_id || r.adset, ad: r.ad_id || r.ad, ad_match: r.ad_match, landing: r.landing, pincode: r.pincode, region: r.region, city: r.city, delivery_state: r.delivery_state, delivery_city: r.delivery_city })[key]
    return key === 'event' || key === 'landing' ? String(actual || '').toLowerCase().includes(v) : String(actual || '').toLowerCase() === v
  }
  const age = (r) => r.age_s + Math.max(0, (now - gotAt.current) / 1000)  // seconds since the last event, kept ticking between polls
  const filteredSessions = data.sessions.filter((r) => actionKeys.every(([key]) => flagMatch(r, key)) && detailFields.every(([key]) => detailMatch(r, key, details[key])))
  const choices = (key) => [...new Map(data.sessions.map((r) => {
    const pair = ({ channel: [r.channel, r.channel], campaign: [r.campaign_id || r.campaign, r.campaign || r.campaign_id], adset: [r.adset_id || r.adset, r.adset || r.adset_id], ad: [r.ad_id || r.ad, r.ad || r.ad_id], pincode: [r.pincode, r.pincode], region: [r.region, r.region], city: [r.city, r.city], delivery_state: [r.delivery_state, r.delivery_state], delivery_city: [r.delivery_city, r.delivery_city] })[key]
    return pair?.[0] ? [pair[0], pair[1]] : null
  }).filter(Boolean)).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
  const counts = {
    live: filteredSessions.filter((r) => r.live).length,
    product_view: filteredSessions.filter((r) => r.product_view).length,
    cart: filteredSessions.filter((r) => r.cart).length,
    checkout: filteredSessions.filter((r) => r.checkout).length,
    ordered: filteredSessions.filter((r) => r.ordered).length,
  }
  const filterOptions = [
    { value: 'all', label: `All (${num(filteredSessions.length)})` },
    { value: 'live', label: `Live (${num(counts.live)})` },
    { value: 'product_view', label: `Product viewed (${num(counts.product_view)})` },
    { value: 'cart', label: `Added to cart (${num(counts.cart)})` },
    { value: 'checkout', label: `Checkout (${num(counts.checkout)})` },
    { value: 'ordered', label: `Ordered (${num(counts.ordered)})` },
  ]
  const rows = filteredSessions.filter((r) => (only === 'all' || (only === 'live' && r.live) || (only === 'product_view' && r.product_view) || (only === 'cart' && r.cart) || (only === 'checkout' && r.checkout) || (only === 'ordered' && r.ordered))
    && (!q || [r.who, r.entry, r.current, r.place, r.source, r.campaign, r.adset, r.ad, r.device, r.session_id, r.last_event].some((v) => String(v || '').toLowerCase().includes(q))))
  const narrowed = rows.length < data.sessions.length  // by the session filters, the chips or the search
  const cut = data.total > data.sessions.length
  const stale = data.as_of ? (now - new Date(data.as_of).getTime()) / 1000 : null

  return (
    <>
      <div className="lv-top">
        <button type="button" className={`lv-pill${live ? ' on' : ''}`} aria-pressed={live} onClick={() => setLive(!live)} title={live ? 'Pause automatic updates' : 'Resume automatic updates'}>
          <span className={`lv-dot${live ? ' pulse' : ' off'}`} />{live ? 'Live' : 'Paused'}
        </button>
        <span className="muted" style={{ fontSize: 13 }} role="status">{loading ? 'Updating…' : `Updated ${ago(Math.max(0, (now - gotAt.current) / 1000))}`} · Today, India time</span>
        <span className="lv-spacer" />
        <label className="muted lv-ctl">Refresh every
          <select value={secs} onChange={(e) => setSecs(Number(e.target.value))} aria-label="Refresh interval">
            {INTERVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <button type="button" className="btn small" onClick={() => load(true)} disabled={loading}>Update now</button>
      </div>
      <div className="chip-row">
        <button type="button" className={`btn ${panel ? 'primary' : ''}`} aria-expanded={panel} onClick={() => setPanel(!panel)}>Session filters {panel ? '▴' : '▾'}</button>
        {(Object.values(flags).some((v) => v !== 'any') || Object.values(details).some(Boolean)) && <button type="button" className="btn" onClick={() => { setFlags({}); setDetails({}) }}>Clear session filters</button>}
      </div>
      {panel && <Card title="Filter sessions" sub="Choose Did or Did not for actions, then narrow by source, ad, page, or place. Filters apply to today’s live sessions.">
        <div className="filter-grid">
          <div className="filter-group"><div className="filter-title">Shopping</div>{actionKeys.slice(0, 5).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
          <div className="filter-group"><div className="filter-title">Account & engagement</div>{actionKeys.slice(5, 10).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
          <div className="filter-group"><div className="filter-title">Assistant & delivery</div>{actionKeys.slice(10).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
          <div className="filter-group" style={{ gridColumn: '1 / -1' }}>
            <div className="filter-title">Source & place</div>
            <div className="lv-filter-details">
              {detailFields.map(([key, label]) => (
                <label key={key} className="flag-row">
                  <span className="flag-name">{label}</span>
                  {['event', 'landing'].includes(key) ? (
                    <input className="field" value={details[key] || ''} onChange={setDetail(key)} aria-label={label} placeholder={`Filter ${label.toLowerCase()}`} />
                  ) : (
                    <select className="field" value={details[key] || ''} onChange={setDetail(key)} aria-label={label}>
                      <option value="">{key === 'ad_match' ? 'Any' : `All ${label.toLowerCase()}s`}</option>
                      {(key === 'ad_match' ? [['id', 'Exact ad id'], ['name', 'Matched by name'], ['probable', 'Probable'], ['unmatched', 'No ad matches'], ['none', 'No ad in the link']] : choices(key)).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
                    </select>
                  )}
                </label>
              ))}
            </div>
          </div>
        </div>
      </Card>}
      {(data.feed_error || err || (stale != null && stale > Math.max(60, secs * 3) && live)) && (
        <div className="banner err" role="alert">The live feed is behind{data.feed_error ? `: ${data.feed_error}` : err ? `: ${err}` : ''}. Showing what was last received{stale != null ? ` (${ago(stale)})` : ''}.</div>
      )}

      <div className="kpis">
        <Kpi label="Live now" value={num(k.live)} note={`active in the last ${Math.round(data.live_window_s / 60)} min`} onClick={() => setOnly('live')} hint="Show live sessions" />
        <Kpi label="Sessions today" value={num(k.sessions)} note={`${num(k.people)} people`} onClick={() => setOnly('all')} hint="Show all sessions" />
        <Kpi label="Added to cart" value={num(k.carts)} note={`${pct(k.sessions ? k.carts / k.sessions : 0, 1)} of sessions`} onClick={() => setOnly('cart')} hint="Show sessions that added to cart" />
        <Kpi label="Reached checkout" value={num(k.checkouts)} note={`${pct(k.sessions ? k.checkouts / k.sessions : 0, 1)} of sessions`} onClick={() => setOnly('checkout')} hint="Show sessions that reached checkout" />
        <Kpi label="Orders placed" value={num(k.orders)} note={`${pct(k.sessions ? k.orders / k.sessions : 0, 2)} of sessions`} onClick={() => setOnly('ordered')} hint="Show sessions that ordered" />
      </div>

      <SessionsOverTime rows={rows} totals={cut && !narrowed ? data.per_minute : null} now={data.server_now}
        note={narrowed ? `only the ${num(rows.length)} sessions shown below` : ''} />

      <Card title="Today's sessions" sub={`Click a row to see its events.${data.total > data.sessions.length ? ` Showing the latest ${data.sessions.length} of ${num(data.total)}.` : ''}`}
        right={<ExportBtn rows={rows} name="realtime-sessions" />}>
        <div className="chip-row">
          <Search value={search} onChange={setSearch} placeholder="Search name, page, place, source, campaign, ad set, ad or session id…" />
          <label className="muted lv-ctl" title="Staff, test, developer and bot traffic is hidden by default, like on the other pages">
            <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} /> Include internal / test
          </label>
          <Chips value={only} onChange={setOnly} options={filterOptions} />
        </div>
        <Table id="realtime.sessions.v3" rows={rows} rowId={(r) => r.session_id} onRow={(r) => setOpen(r.session_id)}
          rowClass={(r) => `${r.is_excluded ? 'excluded' : ''} ${r.live ? 'lv-live' : ''}`} empty={only === 'all' && !q ? 'No sessions yet today.' : 'No sessions match. Try another filter or clear the search.'}
          cols={[
            { label: 'Last activity', cls: 'nw', sortBy: 'last_at', render: (r) => <><span className={`lv-dot${r.live ? ' pulse' : ' off'}`} title={r.live ? 'Live' : 'Not active right now'} /> <span title={tod(r.last_at)}>{ago(age(r))}</span>{r.is_excluded && <> <Badge tone="bad">internal</Badge></>}</> },
            { label: 'Who', cls: 'nw', sortBy: 'who', render: (r) => (r.known ? <b>{r.who}</b> : <span className="muted">{r.who}</span>) },
            { label: 'On page', render: (r) => <span className="trunc" style={{ display: 'inline-block', maxWidth: 220 }} title={pretty(r.current)}>{pageName(r.current)}</span> },
            { label: 'Progress', cls: 'nw', sortBy: 'stage', render: (r) => <Steps n={r.stage} /> },
            { label: 'Place', render: (r) => (r.place ? <span className="trunc" style={{ display: 'inline-block', maxWidth: 160 }} title={r.place}>{r.place}</span> : <span className="muted">–</span>) },
            { label: 'Device', cls: 'nw', sortBy: 'device', render: (r) => r.device },
            { label: 'Source', cls: 'nw', sortBy: 'source', render: (r) => r.source },
            { label: 'Campaign', cls: 'nw', sortBy: 'campaign', render: (r) => <Name v={r.campaign} /> },
            { label: 'Ad set', cls: 'nw', sortBy: 'adset', render: (r) => <Name v={r.adset} /> },
            { label: 'Ad', cls: 'nw', sortBy: 'ad', render: (r) => <Name v={r.ad} /> },
            { label: 'Events', num: true, sortBy: 'events', render: (r) => r.events },
            { label: 'Time on site', hidden: true, num: true, sortBy: 'duration_s', render: (r) => dur(r.duration_s) },
            { label: 'Started', hidden: true, cls: 'nw', sortBy: 'started_at', render: (r) => tod(r.started_at) },
            { label: 'Last event', hidden: true, cls: 'mono', render: (r) => <span className="muted">{r.last_event}</span> },
            { label: 'Entry page', hidden: true, render: (r) => pageName(r.entry) },
            { label: 'Session id', hidden: true, cls: 'mono nw', render: (r) => r.session_id },
          ]} />
      </Card>
      {open && data.sessions.find((r) => r.session_id === open) && <SessionPopup s={data.sessions.find((r) => r.session_id === open)} onClose={() => setOpen(null)} />}
    </>
  )
}
