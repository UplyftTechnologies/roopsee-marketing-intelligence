import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, dt, dur, num, pct, tod, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Search, Skeleton, Table } from '../ui'
import { CopyBtn, SessionEventsTable } from '../components/profile'
import FlagRow from '../components/FlagRow'
import ClarityLink from '../components/ClarityLink'
import { VisitPrices } from '../components/EventPrices'
import SessionsOverTime, { MAX_COMPARE } from '../components/SessionsOverTime'
import Icon from '../components/Icon'
import AdStats from '../components/AdStats'
import { DayInput, addDays, dayName, istDay, minuteOfDay } from '../components/days'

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
const WHY = { 'rule:staff_roles': 'a staff account (admin, rider or doctor)', 'rule:admin_pages': 'opened an /admin page', 'rule:dev_hosts': 'a preview or local dev site', 'rule:non_india': 'outside India', 'rule:crawler_ua': 'a crawler or bot' }
/** Why a session is counted as internal, in words: the server sends "kind:value", or "earlier: ..." when the other pages already hide the visitor or account. */
const whyText = (w) => {
  if (!w) return 'Internal: it matches an exclusion rule'
  const earlier = w.startsWith('earlier: ')
  const text = (earlier ? w.slice(9) : w).split(', ').map((x) => WHY[x] || (/^\w+:/.test(x) ? x.replace(':', ' "') + '"' : x)).join(', ')
  return earlier ? `Internal (already hidden on the other pages): ${text}` : `Internal: ${text}`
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

const ACTION_KEYS = [['product_view', 'Viewed a product'], ['cart', 'Added to cart'], ['checkout', 'Reached checkout'], ['pay', 'Started payment'], ['ordered', 'Ordered'], ['login', 'Known user'], ['login_now', 'Logged in this session'], ['quiz', 'Finished the quiz'], ['search', 'Searched'], ['roop', 'Opened Roop'], ['roop_asked', 'Asked Roop a question'], ['address', 'Saved an address'], ['location', 'Chose pincode / location']]
const DETAIL_FIELDS = [['channel', 'Channel'], ['event', 'Had event'], ['campaign', 'Campaign'], ['adset', 'Ad set'], ['ad', 'Ad'], ['ad_match', 'Ad link'], ['landing', 'Landed on product'], ['pincode', 'Pincode'], ['region', 'Browsing region'], ['city', 'Browsing city'], ['delivery_state', 'Delivery state'], ['delivery_city', 'Delivery city']]

const flagMatch = (r, key, state) => {
  if (!state || state === 'any') return true
  const has = key === 'location' ? Boolean(r.pincode) : Boolean(r[key])
  return state === 'did' ? has : !has
}
const detailMatch = (r, key, value) => {
  if (!value?.trim()) return true
  const v = value.trim().toLowerCase()
  const actual = ({ channel: r.channel, event: r.last_event, campaign: r.campaign_id || r.campaign, adset: r.adset_id || r.adset, ad: r.ad_id || r.ad, ad_match: r.ad_match, landing: r.landing, pincode: r.pincode, region: r.region, city: r.city, delivery_state: r.delivery_state, delivery_city: r.delivery_city })[key]
  return key === 'event' || key === 'landing' ? String(actual || '').toLowerCase().includes(v) : String(actual || '').toLowerCase() === v
}
/** The session filters, the chip and the search box. The chip values are row fields: live, cart, checkout … */
const passesFilters = (r, { flags, details }) => ACTION_KEYS.every(([key]) => flagMatch(r, key, flags[key])) && DETAIL_FIELDS.every(([key]) => detailMatch(r, key, details[key]))
const passesView = (r, only, q) => (only === 'all' || Boolean(r[only]))
  && (!q || [r.who, r.entry, r.current, r.place, r.source, r.campaign, r.adset, r.ad, r.device, r.session_id, r.last_event].some((v) => String(v || '').toLowerCase().includes(q)))

/** The CSV's columns. A name that matches a table column is left out with it when "shown columns only" is ticked. */
const CSV_FIELDS = [['Last activity', (r) => dt(r.last_at)], ['Started', (r) => dt(r.started_at)], ['Who', 'who'], ['On page', (r) => pageName(r.current)], ['Progress', 'stage_name'],
  ['Place', 'place'], ['Country', 'country'], ['Pincode', 'pincode'], ['Device', 'device'], ['Source', 'source'], ['Campaign', 'campaign'], ['Ad set', 'adset'], ['Ad', 'ad'],
  ['Products compared', (r) => (r.products || []).map((p) => `${p.did}: ${p.name}`).join('; ')],
  ['Events', 'events'], ['Time on site', (r) => dur(r.duration_s)], ['Last event', 'last_event'], ['Entry page', (r) => pageName(r.entry)],
  ['Session id', 'session_id'], ['Visitor id', 'visitor_id'], ['User id', 'user_id'], ['IP address', 'ip'],
  ['Internal', (r) => (r.is_excluded ? 'Yes' : 'No')], ['Why internal', (r) => (r.is_excluded ? whyText(r.excluded_why) : '')]]

/** Who the visit was and where from: the ids can be copied. The user id is there only for a logged-in visitor. */
function SessionIds({ s }) {
  const items = [['Session ID', s.session_id, true], ['Visitor ID', s.visitor_id, true], ...(s.user_id ? [['User ID', s.user_id, true]] : []), ['IP address', s.ip, true],
    ['Location', [s.place, s.country && s.country !== s.place ? s.country : null, s.pincode].filter(Boolean).join(', ')]]
  return (
    <dl className="lv-ids">
      {items.map(([label, value, copy]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={copy ? 'mono' : undefined}>{value || '–'}</dd>
          {copy && value && <CopyBtn text={value} title={`Copy ${label}`} />}
        </div>
      ))}
    </dl>
  )
}

/** The Clarity icon for a session of `day`. It searches the day before too: a visit can have started before midnight (India),
 *  and the start time here is in UTC, so its date is the day before until 5:30 am. */
const Recording = ({ r, day }) => <ClarityLink r={r} from={addDays(day, -1)} to={day} />

/** Sessions started in each minute of the day, of the rows shown. A cut-short list with nothing narrowing it takes the server's full totals. */
const startsPerMinute = (day, rows) => {
  if (day.total > day.sessions.length && rows.length === day.sessions.length) return day.per_minute
  const counts = {}
  for (const r of rows) { const m = minuteOfDay(r.started_at); counts[m] = (counts[m] || 0) + 1 }
  return counts
}

/** The compared dates' sessions: read when first asked for and kept while the page is open. Today is read again every minute. */
function useOtherDays(dates, today, internal) {
  const [got, setGot] = useState({})
  const have = useRef(got)
  have.current = got
  const busy = useRef(new Set())
  const keyOf = useCallback((d) => `${d}|${internal ? 1 : 0}|${d === today ? 'live' : 'done'}`, [internal, today])
  const read = useCallback(async (d) => {
    const key = keyOf(d)
    if (busy.current.has(key)) return
    busy.current.add(key)
    setGot((g) => (g[key]?.error ? { ...g, [key]: { data: g[key].data } } : g))
    try {
      const data = await api('/realtime', { params: { date: d === today ? undefined : d, include_excluded: internal || undefined } })
      setGot((g) => ({ ...g, [key]: { data } }))
    } catch (e) { setGot((g) => ({ ...g, [key]: { data: g[key]?.data, error: e.message } })) } finally { busy.current.delete(key) }
  }, [keyOf, today, internal])
  const wanted = dates.join()
  useEffect(() => { wanted.split(',').filter(Boolean).forEach((d) => { if (d === today || !have.current[keyOf(d)]?.data) read(d) }) }, [wanted, today, keyOf, read])
  useEffect(() => {
    if (!wanted.split(',').includes(today)) return undefined
    const t = setInterval(() => { if (!document.hidden) read(today) }, 60000)
    return () => clearInterval(t)
  }, [wanted, today, read])
  const of = useCallback((d) => got[keyOf(d)] || {}, [got, keyOf])
  return [of, read]
}

const IDLE_POLL_S = 60  // a session with no event for 5 minutes is asked about only now and then
const FRESH_MS = 4000   // how long a new row stays highlighted
const at = (e) => Date.parse(e.at)

/** The events already shown plus those just received: same event (id) once, oldest first (a late event slots in where it happened). null when nothing is new. */
function mergeEvents(have, got) {
  const ids = new Set(have.map((e) => e.id))
  const add = got.filter((e) => !ids.has(e.id))
  if (!add.length) return null
  return { events: [...have, ...add].sort((x, y) => at(x) - at(y)), added: add.map((e) => e.id) }
}

/** Pop-up with the session's events, the same table as the Sessions page (generic name, technical name, Details, Raw data, groups and search).
 *  While today is live it asks for the events after the last one it has, every `secs` seconds, and adds them to the table. */
function SessionPopup({ s, day, date, following, secs, now, onClose }) {
  const [events, setEvents] = useState(null)
  const [err, setErr] = useState('')
  const [fresh, setFresh] = useState(null)
  const [syncedAt, setSyncedAt] = useState(0)
  const [stale, setStale] = useState(false)  // the last attempt to update failed; what is shown is still right up to the last good one
  const have = useRef(null)
  have.current = events
  const asking = useRef(false)
  const gone = useRef(false)
  const fadeTimer = useRef(0)
  const sid = s.session_id
  useEffect(() => {
    let off = false
    gone.current = false
    setEvents(null); setErr(''); setFresh(null); setStale(false)
    api('/realtime/session', { params: { session_id: sid, date: date || undefined } }).then((d) => { if (!off) { setEvents(d.events); setSyncedAt(Date.now()) } }).catch((e) => { if (!off) setErr(e.message) })
    return () => { off = true; gone.current = true; clearTimeout(fadeTimer.current) }
  }, [sid, date])
  const poll = useCallback(async () => {
    const cur = have.current
    if (!cur || asking.current) return
    asking.current = true
    try {
      const d = await api('/realtime/session', { params: { session_id: sid, after: cur.length ? cur[cur.length - 1].at : undefined } })
      if (gone.current) return
      setSyncedAt(Date.now()); setStale(false)
      const m = d.incremental ? mergeEvents(have.current, d.events) : { events: d.events, added: [] }
      if (!m) return
      setEvents(m.events)
      if (m.added.length) {
        setFresh(new Set(m.added))
        clearTimeout(fadeTimer.current)
        fadeTimer.current = setTimeout(() => setFresh(null), FRESH_MS)
      }
    } catch { if (!gone.current) setStale(true) } finally { asking.current = false }
  }, [sid])
  const every_ms = (s.live ? secs : Math.max(secs, IDLE_POLL_S)) * 1000
  useEffect(() => {  // only today, with Live on and the browser tab in view
    if (!following) return undefined
    const t = setInterval(() => { if (!document.hidden) poll() }, every_ms)
    const vis = () => { if (!document.hidden) poll() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [following, every_ms, poll])
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal-back')) onClose() }  // a price pop-up open on top takes the key itself
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])
  const status = !syncedAt || date ? null
    : !following ? 'Live updates are off. Turn Live on to follow this visit.'
      : `${stale ? 'Could not refresh, trying again' : `Updating every ${every(every_ms / 1000)}`} · updated ${ago((now - syncedAt) / 1000)}`
  return createPortal(
    <div className="lv-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card lv-modal" role="dialog" aria-modal="true" aria-label="Session events">
        <div className="row-between" style={{ gap: 12, alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 17 }}><b>{s.who}</b> {s.live && <Badge tone="good">live</Badge>} {s.is_excluded && <Badge tone="bad">internal</Badge>} <Recording r={s} day={day} /></div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{[s.device, s.source].filter(Boolean).join(' · ')}</div>
            {s.is_excluded && <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{whyText(s.excluded_why)}. Not counted in the totals.</div>}
            {status && <div className={`lv-live${stale || !following ? ' warn' : ''}`} role="status">{status}</div>}
          </div>
          <button type="button" className="btn small" autoFocus onClick={onClose}>Close</button>
        </div>
        <SessionIds s={s} />
        <div className="lv-facts">
          <div><span>Started</span><b>{tod(s.started_at)}</b></div>
          <div><span>Time on site</span><b>{dur(s.duration_s)}</b></div>
          <div><span>Events</span><b>{num(s.events)}</b></div>
          <div className="lv-fact-wide"><span>Progress</span><Steps n={s.stage} /></div>
        </div>
        <div className="lv-tl">
          {err ? <div className="muted">{err}</div> : !events ? <div className="muted">Loading events…</div> : <SessionEventsTable events={events} follow={following} fresh={fresh} />}
        </div>
      </div>
    </div>, document.body)
}

/** Real Time: one day's sessions, built from the event log. Today refreshes by itself (every 10 seconds unless changed); earlier days can be picked and compared. */
export default function RealTime() {
  const [live, setLive] = usePersisted('realtime.live', true)
  const [secs, setSecs] = usePersisted('realtime.secs', 10)
  const [picked, setPicked] = usePersisted('realtime.date', '')  // '' = today
  const [compare, setCompare] = usePersisted('realtime.compare', [])  // [{date, slot}]: the slot keeps a date's colour when another is removed
  const [showInternal, setShowInternal] = usePersisted('realtime.internal', false)
  const [only, setOnly] = usePersisted('realtime.only', 'all')
  const [search, setSearch] = useState('')
  const [panel, setPanel] = usePersisted('realtime.filters.panel', false)
  const [flags, setFlags] = usePersisted('realtime.filters.flags', {})
  const [details, setDetails] = usePersisted('realtime.filters.details', {})
  const [open, setOpen] = useState(null)
  const [priceOf, setPriceOf] = useState(null)  // the products of the visit whose price comparison is open (kept as clicked: the list refreshes under it)
  const closePrices = useCallback(() => setPriceOf(null), [])
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [now, setNow] = useState(Date.now())
  const gotAt = useRef(Date.now())
  const nav = useRef(null)

  const today = istDay(now)
  const date = picked && picked < today ? picked : ''  // an earlier day; '' = today, live
  const shownDay = date || today
  const request = `${date}|${showInternal}`
  const wanted = useRef(request)  // an answer for a date no longer on screen is dropped
  wanted.current = request
  const busy = useRef(new Set())

  const load = useCallback(async (force = false) => {
    if (busy.current.has(request)) return
    busy.current.add(request)
    setLoading(true)
    try {
      const d = await api('/realtime', { params: { date: date || undefined, include_excluded: showInternal || undefined, refresh_now: force || undefined } })
      if (wanted.current !== request) return
      gotAt.current = Date.now()
      setData({ ...d, forDate: date })
      setErr('')
    } catch (e) { if (wanted.current === request) setErr(e.message) } finally { busy.current.delete(request); if (wanted.current === request) setLoading(false) }
  }, [request, date, showInternal])

  useEffect(() => { setErr(''); load() }, [load])
  useEffect(() => {  // poll while today is on screen, live and the browser tab is visible
    if (!live || date) return undefined
    const t = setInterval(() => { if (!document.hidden) load() }, secs * 1000)
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [live, date, load, secs])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  useEffect(() => {  // the table's heading is pinned under the bar, whose height changes when it wraps
    const el = nav.current
    const set = () => document.documentElement.style.setProperty('--rt-nav-h', `${el.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const shown = data?.forDate === date ? data : null  // what was last received, when it is for the date on screen
  const q = search.trim().toLowerCase()
  const view = date && only === 'live' ? 'all' : only  // nothing is live on an earlier day
  const filteredSessions = useMemo(() => (shown ? shown.sessions.filter((r) => passesFilters(r, { flags, details })) : []), [shown, flags, details])
  const rows = useMemo(() => filteredSessions.filter((r) => passesView(r, view, q)), [filteredSessions, view, q])

  const compared = compare.filter((c) => c.date !== shownDay && c.date <= today).slice(0, MAX_COMPARE)
  const comparedKey = compared.map((c) => `${c.date}:${c.slot}`).join()
  const [otherDay, retryDay] = useOtherDays(compared.map((c) => c.date), today, showInternal)
  const series = useMemo(() => {
    if (!shown) return null
    const nowMinute = minuteOfDay(shown.server_now)
    return [{ date: shownDay, color: 'var(--series-1)', counts: startsPerMinute(shown, rows), last: date ? 24 * 60 - 1 : nowMinute },
      ...compared.map((c) => {
        const { data: d, error } = otherDay(c.date)
        const last = c.date === today ? (d ? minuteOfDay(d.server_now) : minuteOfDay(Date.now())) : 24 * 60 - 1
        const kept = d?.sessions.filter((r) => passesFilters(r, { flags, details }) && passesView(r, only === 'live' ? 'all' : only, q))
        return { date: c.date, color: `var(--rt-${c.slot})`, counts: d ? startsPerMinute(d, kept) : null, last, error }
      })]
  }, [shown, rows, comparedKey, otherDay, shownDay, today, date, flags, details, only, q]) // eslint-disable-line react-hooks/exhaustive-deps

  const addCompare = useCallback((d) => setCompare((old) => {
    const kept = old.filter((c) => c.date !== shownDay)
    if (d === shownDay || kept.some((c) => c.date === d) || kept.length >= MAX_COMPARE) return old
    const slot = [2, 3, 4].find((n) => !kept.some((c) => c.slot === n))
    return [...kept, { date: d, slot }]
  }), [shownDay, setCompare])
  const removeCompare = useCallback((d) => setCompare((old) => old.filter((c) => c.date !== d)), [setCompare])
  const pickDay = (d) => { setOpen(null); setPicked(d >= today ? '' : d) }

  const k = shown?.kpis
  const internalN = shown ? (showInternal ? shown.total - k.sessions : shown.hidden_sessions) : 0  // internal sessions: shown in the table (not in the totals) or hidden
  const setFlag = (key, state) => setFlags((old) => ({ ...old, [key]: state }))
  const setDetail = (key) => (e) => setDetails((old) => ({ ...old, [key]: e.target.value }))
  const choices = (key) => {
    const found = new Map((shown?.sessions || []).map((r) => {
      const pair = ({ channel: [r.channel, r.channel], campaign: [r.campaign_id || r.campaign, r.campaign || r.campaign_id], adset: [r.adset_id || r.adset, r.adset || r.adset_id], ad: [r.ad_id || r.ad, r.ad || r.ad_id], pincode: [r.pincode, r.pincode], region: [r.region, r.region], city: [r.city, r.city], delivery_state: [r.delivery_state, r.delivery_state], delivery_city: [r.delivery_city, r.delivery_city] })[key]
      return pair?.[0] ? [pair[0], pair[1]] : null
    }).filter(Boolean))
    if (details[key] && !found.has(details[key])) found.set(details[key], details[key])  // chosen on another date: keep it visible
    return [...found.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
  }
  const count = (key) => filteredSessions.filter((r) => r[key]).length
  const filterOptions = [
    { value: 'all', label: `All (${num(filteredSessions.length)})` },
    ...(date ? [] : [{ value: 'live', label: `Live (${num(count('live'))})` }]),
    { value: 'product_view', label: `Product viewed (${num(count('product_view'))})` },
    { value: 'cart', label: `Added to cart (${num(count('cart'))})` },
    { value: 'checkout', label: `Checkout (${num(count('checkout'))})` },
    { value: 'ordered', label: `Ordered (${num(count('ordered'))})` },
  ]
  const age = (r) => r.age_s + Math.max(0, (now - gotAt.current) / 1000)  // seconds since the last event, kept ticking between polls
  const narrowed = shown && rows.length < shown.sessions.length  // by the session filters, the chips or the search
  const stale = !date && shown?.as_of ? (now - new Date(shown.as_of).getTime()) / 1000 : null
  // today, switched to live, but nothing new is arriving: the bar must not keep saying "Live"
  const behind = !date && live && Boolean(shown ? shown.feed_error || err || (stale != null && stale > Math.max(60, secs * 3)) : err)
  const status = date ? ['past', 'Past day'] : !live ? ['paused', 'Paused'] : behind ? ['behind', 'Behind'] : ['live', 'Live']
  const nFilters = Object.values(flags).filter((v) => v !== 'any').length + Object.values(details).filter(Boolean).length
  const note = [narrowed && `only the ${num(rows.length)} sessions shown below`, compared.length && narrowed && 'your filters apply to every date',
    compared.length && view === 'live' && 'except “Live”, on other dates'].filter(Boolean).join(' · ')

  return (
    <>
      <div ref={nav} className="rt-nav" role="toolbar" aria-label="Real Time controls">
        <div className="rt-group">
          {date ? <span className="rt-status past"><Icon name="calendar" size={15} />{status[1]}</span> : (
            <button type="button" className={`rt-status ${status[0]}`} aria-pressed={live} onClick={() => setLive(!live)} title={live ? 'Pause automatic updates' : 'Resume automatic updates'}>
              <span className={`lv-dot${status[0] === 'live' ? ' pulse' : status[0] === 'paused' ? ' off' : ''}`} />{status[1]}
            </button>
          )}
          <div className="rt-stepper">
            <button type="button" onClick={() => pickDay(addDays(shownDay, -1))} aria-label="Previous day" title="Previous day"><Icon name="left" size={16} /></button>
            <DayInput value={shownDay} max={today} onPick={pickDay} label="Date to show" />
            <button type="button" onClick={() => pickDay(addDays(shownDay, 1))} disabled={!date} aria-label="Next day" title="Next day"><Icon name="right" size={16} /></button>
          </div>
          {date && <button type="button" className="btn" onClick={() => pickDay(today)}>Today</button>}
          <span className="rt-when" role="status">
            {date ? dayName(date, today) : loading ? 'Updating…' : `Updated ${ago(Math.max(0, (now - gotAt.current) / 1000))}`}
            <small title={date && shown?.source === 'local' ? 'Read from this computer\'s copy of the event log (complete for this day). Press Refresh data to update the copy.' : undefined}>India time{date && shown?.source ? ` · ${shown.source === 'local' ? 'local copy' : 'Supabase'}` : ''}</small>
          </span>
        </div>
        <div className="rt-group rt-actions">
          <button type="button" className={`btn rt-btn${panel ? ' primary' : ''}`} aria-expanded={panel} onClick={() => setPanel(!panel)}>
            <Icon name="sliders" size={15} />Session filters{nFilters > 0 && <span className="rt-count">{nFilters}</span>}
          </button>
          {nFilters > 0 && <button type="button" className="btn" onClick={() => { setFlags({}); setDetails({}) }}>Clear</button>}
          {!date && (
            <>
              <span className="rt-sep" />
              <label className="rt-every">Refresh every
                <select value={secs} onChange={(e) => setSecs(Number(e.target.value))} aria-label="Refresh interval">
                  {INTERVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <button type="button" className="btn rt-btn" onClick={() => load(true)} disabled={loading}><Icon name="refresh" size={15} />Update now</button>
            </>
          )}
        </div>
      </div>
      {!shown ? (err ? <div className="banner err" role="alert">Could not load {date ? dayName(date, today) : 'live events'}. {err} <button type="button" className="btn small" onClick={() => load(true)}>Try again</button></div>
        : <>{date && <p className="muted" role="status">Reading {dayName(date, today)}… the first time can take up to half a minute.</p>}<Skeleton /></>) : (
        <>
          {panel && <Card title="Filter sessions" sub="Choose Did or Did not for actions, then narrow by source, ad, page, or place. Filters apply to the date on screen and to compared dates.">
            <div className="filter-grid">
              <div className="filter-group"><div className="filter-title">Shopping</div>{ACTION_KEYS.slice(0, 5).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
              <div className="filter-group"><div className="filter-title">Account & engagement</div>{ACTION_KEYS.slice(5, 10).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
              <div className="filter-group"><div className="filter-title">Assistant & delivery</div>{ACTION_KEYS.slice(10).map(([key, label]) => <FlagRow key={key} label={label} state={flags[key] || 'any'} onChange={(v) => setFlag(key, v)} />)}</div>
              <div className="filter-group" style={{ gridColumn: '1 / -1' }}>
                <div className="filter-title">Source & place</div>
                <div className="lv-filter-details">
                  {DETAIL_FIELDS.map(([key, label]) => (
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
          {(shown.feed_error || err || (stale != null && stale > Math.max(60, secs * 3) && live)) && (
            <div className="banner err" role="alert">{date ? 'Could not read this day again' : 'The live feed is behind'}{shown.feed_error ? `: ${shown.feed_error}` : err ? `: ${err}` : ''}. Showing what was last received{stale != null ? ` (${ago(stale)})` : ''}.</div>
          )}

          {shown.warnings?.map((w) => <div key={w} className="banner" role="alert">{w}</div>)}

          <div className="kpis">
            {!date && <Kpi label="Live now" value={num(k.live)} note={`active in the last ${Math.round(shown.live_window_s / 60)} min`} onClick={() => setOnly('live')} hint="Show live sessions" />}
            <Kpi label={date ? 'Sessions' : 'Sessions today'} value={num(k.sessions)} note={`${num(k.people)} people`} onClick={() => setOnly('all')} hint="Show all sessions" />
            <Kpi label="Added to cart" value={num(k.carts)} note={`${pct(k.sessions ? k.carts / k.sessions : 0, 1)} of sessions`} onClick={() => setOnly('cart')} hint="Show sessions that added to cart" />
            <Kpi label="Reached checkout" value={num(k.checkouts)} note={`${pct(k.sessions ? k.checkouts / k.sessions : 0, 1)} of sessions`} onClick={() => setOnly('checkout')} hint="Show sessions that reached checkout" />
            <Kpi label="Orders placed" value={num(k.orders)} note={`${pct(k.sessions ? k.orders / k.sessions : 0, 2)} of sessions`} onClick={() => setOnly('ordered')} hint="Show sessions that ordered" />
          </div>

          <SessionsOverTime key={shownDay} series={series} today={today} onAdd={addCompare} onRemove={removeCompare} onRetry={retryDay} note={note} />

          <AdStats rows={rows} today={!date} nowMinute={minuteOfDay(shown.server_now)} details={details} cut={shown.total > shown.sessions.length}
            onPick={(key, value) => setDetails((old) => ({ ...old, [key]: value }))} />

          <Card title={date ? `Sessions on ${dayName(date, today)}` : "Today's sessions"} sub={`Click a row to see its events.${shown.total > shown.sessions.length ? ` Showing the latest ${shown.sessions.length} of ${num(shown.total)}.` : ''}`}
            right={<ExportBtn rows={rows} fields={CSV_FIELDS} name={`realtime-sessions-for-${shownDay}`} />}
            pinned={(
              <div className="chip-row">
                <Search value={search} onChange={setSearch} placeholder="Search name, page, place, source, campaign, ad set, ad or session id…" />
                <label className="muted lv-ctl" title="Staff, test, developer and bot traffic is hidden by default, like on the other pages">
                  <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} /> Include internal / test
                  {internalN > 0 && <span> ({num(internalN)} {showInternal ? 'shown, not in the totals' : 'hidden'})</span>}
                </label>
                <Chips value={view} onChange={setOnly} options={filterOptions} />
              </div>
            )}>
            <Table id="realtime.sessions.v3" resetKey={`${shownDay}|${view}|${q}`} rows={rows} rowId={(r) => r.session_id} onRow={(r) => setOpen(r.session_id)}
              rowClass={(r) => `${r.is_excluded ? 'excluded' : ''} ${r.live ? 'lv-live' : ''} ${r.cart || r.checkout || r.ordered || r.saved_address || r.login_now ? 'session-key-event' : ''}`} empty={view === 'all' && !q ? (date ? 'No sessions on this day.' : 'No sessions yet today.') : 'No sessions match. Try another filter or clear the search.'}
              cols={[
                { label: 'Last activity', cls: 'nw', sortBy: 'last_at', render: (r) => <>{date ? tod(r.last_at) : <><span className={`lv-dot${r.live ? ' pulse' : ' off'}`} title={r.live ? 'Live' : 'Not active right now'} /> <span title={tod(r.last_at)}>{ago(age(r))}</span></>}{r.is_excluded && <> <span title={whyText(r.excluded_why)}><Badge tone="bad">internal</Badge></span></>}</> },
                { label: 'Clarity', cls: 'nw', render: (r) => <Recording r={r} day={shownDay} /> },
                { label: 'Who', cls: 'nw', sortBy: 'who', render: (r) => (r.known ? <b className="trunc" style={{ display: 'inline-block', maxWidth: 200, verticalAlign: 'bottom' }} title={r.who}>{r.who}</b> : <span className="muted">{r.who}</span>) },
                { label: 'On page', render: (r) => <span className="trunc" style={{ display: 'inline-block', maxWidth: 220 }} title={pretty(r.current)}>{pageName(r.current)}</span> },
                { label: 'Progress', cls: 'nw', sortBy: 'stage', render: (r) => <Steps n={r.stage} /> },
                { label: 'Prices', cls: 'nw', render: (r) => (r.products?.length
                  ? <button type="button" className="btn small no-copy" onClick={(e) => { e.stopPropagation(); setPriceOf(r.products) }} title={r.products.map((p) => `${p.did}: ${p.name}`).join('\n')}>Compare prices{r.products.length > 1 ? ` (${r.products.length})` : ''}</button>
                  : <span className="muted" title="No product could be identified in this visit">–</span>) },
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
          {priceOf && <VisitPrices products={priceOf} onClose={closePrices} />}
          {open && shown.sessions.find((r) => r.session_id === open) && <SessionPopup s={shown.sessions.find((r) => r.session_id === open)} day={shownDay} date={date} following={live && !date} secs={secs} now={now} onClose={() => setOpen(null)} />}
        </>
      )}
    </>
  )
}
