import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { KEY_LABEL, dt, tod } from '../api'
import { Badge, Card, Table } from '../ui'
import { useQuickExclude } from '../shared'
import Icon from './Icon'
import Popover from './Popover'
import EventPrices from './EventPrices'

export const pretty = (p) => { try { return decodeURIComponent(p || '') } catch { return p || '' } }
const label = (e) => (e.event_key ? KEY_LABEL[e.event_key] || e.event_key : e.event_name.replace(/_/g, ' '))
const offset = (s) => {
  if (s < 3600) return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  return `+${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

/** Ordered activity inside one session: clock time, time since the session began, key actions highlighted, repeats grouped. */
const norm = (x) => String(x ?? '').toLowerCase().replace(/[_\-\s]+/g, ' ').trim()
/** Does an event match the search words? Every word must appear in the event name, its label, product, page or search term. */
const matches = (e, words) => {
  const hay = norm([e.event_name, label(e), e.did, e.product_name, e.brand, e.path, e.search_term, ...(e.details || []).map((d) => d.v)].join(' '))
  return words.every((w) => hay.includes(w))
}

/** Pass `query` + `onQuery` to control the search box from outside (for example from a click on an event type). */
export function SessionTimeline({ events, max = 400, query, onQuery }) {
  const [keyOnly, setKeyOnly] = useState(false)
  const [own, setOwn] = useState('')
  const [open, setOpen] = useState(new Set())
  const q = query ?? own
  const setQ = onQuery ?? setOwn
  if (!events || !events.length) return <div className="empty">No events recorded</div>
  const t0 = new Date(events[0].at).getTime()
  const words = norm(q).split(' ').filter(Boolean)
  const rows = []
  let hits = 0
  for (const e of events) {
    if (keyOnly && !e.event_key) continue
    if (words.length) { if (!matches(e, words)) continue; hits += 1 }
    const last = rows[rows.length - 1]
    if (last && !e.event_key && last.e.event_name === e.event_name && last.e.path === e.path) last.n += 1
    else rows.push({ e, n: 1 })
  }
  return (
    <div>
      <div className="tl-tools">
        <input className="field" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events, e.g. address, add to cart…" aria-label="Search events by name" style={{ minWidth: 220 }} />
        <label className="toggle"><input type="checkbox" checked={keyOnly} onChange={(e) => setKeyOnly(e.target.checked)} /> Key actions only</label>
        <span className="muted">{words.length ? `${hits} of ${events.length} events match` : `${events.length} events`}{!words.length && rows.length !== events.length && !keyOnly ? ` · ${rows.length} steps (repeats grouped)` : ''}</span>
        {words.length > 0 && <button type="button" className="btn small" onClick={() => setQ('')}>Clear search</button>}
      </div>
      <div className="timeline">
        {rows.slice(0, max).map(({ e, n }, i) => {
          const detail = [pretty(e.path), e.product_name && `· ${e.product_name}`, e.amount ? `· ₹${e.amount}` : null, e.search_term && `· “${e.search_term}”`].filter(Boolean).join(' ')
          const det = e.details || []
          const isOpen = open.has(e.at + e.event_name)
          const toggleOpen = () => setOpen((p) => { const nx = new Set(p); const k = e.at + e.event_name; if (nx.has(k)) nx.delete(k); else nx.add(k); return nx })
          return (
            <div key={i} className={`tl-item ${e.event_key ? 'key' : ''}`}>
              <span className="tl-time">{tod(e.at)} <small>{offset(Math.max(0, Math.round((new Date(e.at).getTime() - t0) / 1000)))}</small></span>
              <b>{label(e)}</b>{n > 1 && <span className="muted"> ×{n}</span>} <span className="muted">{detail}</span>
              {det.length > 0 && <button type="button" className="tl-more" onClick={toggleOpen} aria-expanded={isOpen} title={isOpen ? 'Hide the data of this event' : 'Show all data recorded for this event'}>{isOpen ? 'Hide data' : 'Data'}</button>}
              {isOpen && <dl className="tl-all">{det.map((d) => <div key={d.k}><dt>{d.k}</dt><dd>{d.v}</dd></div>)}</dl>}
            </div>
          )
        })}
      </div>
      {words.length > 0 && rows.length === 0 && <div className="empty">No event matches “{q}”.</div>}
      {rows.length > max && <div className="muted" style={{ marginTop: 6 }}>Showing the first {max} of {rows.length} steps.</div>}
    </div>
  )
}

const CATS = [
  { id: 'visits', label: 'Visits & pages' }, { id: 'browsing', label: 'Browsing' }, { id: 'cart', label: 'Cart & orders' }, { id: 'clicks', label: 'Other clicks' },
  { id: 'login', label: 'Login & account' }, { id: 'roop', label: 'Roop chat' }, { id: 'errors', label: 'Errors & slow pages' },
]
const CART_KEYS = new Set(['add_to_cart', 'view_cart', 'checkout_view', 'pay_started', 'order_placed'])
/** Which group an event belongs to in the session table. */
export function eventCategory(e) {
  const n = e.event_name || ''
  if (n === 'assistant_chat') return 'roop'
  if (/error|fail|slow|timeout|exception|page_load_sample|web_vital/i.test(n)) return 'errors'
  if (/login|logout|signup|sign_up|register|otp|password|account|verify|verified/i.test(n)) return 'login'
  if (CART_KEYS.has(e.event_key) || /cart|checkout|order|payment|pay_|coupon/i.test(n)) return 'cart'
  if (/^(page_viewed|page_view|web_opened|app_opened|session_started|screen_viewed)/i.test(n)) return 'visits'
  if (/click|tap|toggle|ui_/i.test(n)) return 'clicks'
  return 'browsing'
}
const gapText = (s) => (s < 1 ? '–' : s < 60 ? `+${s} sec` : s < 3600 ? `+${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `+${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`)
const cap = (s) => (s ? String(s).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '')

/* ---- An event the way the Telegram event group shows it (backend/src/services/eventservice.js sendWebsiteVisitorEvent on roopsee.com) ---- */
// fields with their own line in the message, then tracker plumbing (mi/payload.py NOISE): neither is repeated in the Value line
const TG_SHOWN = new Set(['userName', 'userId', 'phone', 'sessionId', 'visitorId', 'country', 'city', 'region', 'ip', 'locationText', 'device', 'platform', 'browser',
  'language', 'time', 'page', 'referrer', 'eventName', 'value', 'productName', 'productId', 'product_name', 'product_id', 'brand', 'analytics_event_id',
  'guest_session_id', 'quiz_status', 'product_match_score', 'price', 'section', 'cartItems', 'cartTotal', 'question', 'answer', 'field', 'answerType', 'step',
  'quizAnswerSummary', 'search_term', 'rawBody'])
const TG_NOISE = new Set(['environment', 'analytics_collector', 'user_agent', 'url', 'time_ist', 'timezone', 'timestamp', 'user_name', 'session_id', 'visitor_id',
  'current_page', 'latitude', 'longitude', 'screen_resolution', 'is_first_visit', 'traffic_source', 'traffic_channel', 'traffic_campaign', 'landing_page', 'landing_path',
  'funnel_stage', 'last_action', 'step_in_session', 'pages_viewed', 'seconds_in_session', 'seconds_on_page', 'location_source', 'previous_page', 'first_touch_date',
  'first_touch_channel', 'first_touch_source', 'has_gclid', 'has_fbclid', 'client_surface', 'connection', 'downlink_mbps', 'rtt_ms', 'dom_ready_ms', 'page_link',
  'referrer_host', 'entry_type', 'hidden', 'hiddenCount', 'is_direct_landing', 'entry_page', 'page_type', 'last_pain_point', 'cart_value', 'cart_items'])
const TG_PRIVATE = /(^|_)(address|email|landmark|house|flat|street)(_|$)/i
const has = (v) => v !== null && v !== undefined && v !== ''
const tgVal = (v) => (has(v) ? String(v) : 'Not available')

/** "search term: lipstick · results count: 4": the fields that have no line of their own, like the Value line in Telegram. */
function tgDetails(flat) {
  const parts = []
  for (const [k, raw] of Object.entries(flat)) {
    if (TG_SHOWN.has(k) || TG_NOISE.has(k) || TG_PRIVATE.test(k) || !has(raw)) continue
    let text
    if (Array.isArray(raw)) text = raw.filter((x) => x !== null && typeof x !== 'object').join(', ')
    else if (typeof raw === 'object') text = JSON.stringify(raw).slice(0, 120)
    else text = String(raw)
    if (text) parts.push(`${k.replace(/_/g, ' ')}: ${text.slice(0, 150)}`)
  }
  return parts
}

/** One line of the message: emoji, label, value ("Not available" when empty, as in Telegram). */
const L = ({ i, k, v }) => <div className="tg-line"><span className="tg-ico" aria-hidden="true">{i}</span>{k && <span className="tg-k">{k}: </span>}<span>{tgVal(v)}</span></div>

/** One event as the Telegram event group's message: who, where, device, page, value, then the product / quiz / cart blocks when the event has them. */
export function TelegramCard({ e }) {
  const r = e.raw || {}
  const x = r.extra_data && typeof r.extra_data === 'object' && !Array.isArray(r.extra_data) ? r.extra_data : {}
  const flat = { ...x, ...(x.rawBody && typeof x.rawBody === 'object' ? x.rawBody : {}) }
  const pick = (...keys) => keys.map((k) => (k in r ? r[k] : flat[k])).find(has)
  const name = pick('user_name', 'userName')
  const known = has(name) && String(name).toLowerCase() !== 'guest'
  // The backend copy already stores the value with the page's extra fields joined (value · details): add only what it does not have yet
  const value = has(r.value) ? String(r.value) : has(flat.value) ? String(flat.value) : ''
  const extra = tgDetails(flat).filter((d) => !value.includes(d))
  const valueLine = [value, ...extra].filter(Boolean).join(' · ')
  const place = [pick('country'), pick('city'), pick('region')].filter(has).join(', ')
  const device = [pick('device'), pick('platform'), pick('browser')].filter((v) => has(v) && !/^(unknown|mozilla\/)/i.test(String(v))).join(', ')
  const product = pick('productName', 'product_name', 'item_name')
  const hasProduct = [product, pick('productId', 'product_id'), flat.brand, flat.price, flat.section].some(has)
  const hasCart = has(flat.cartItems) && !(Array.isArray(flat.cartItems) && !flat.cartItems.length)
  const hasAnswer = [flat.quizAnswerSummary, flat.question, flat.answer, flat.field, flat.answerType, flat.step].some(has)
  const quiz = flat.quiz_status
  const score = flat.product_match_score
  return (
    <div className="tg-card">
      <div className="tg-title">{known ? '💌' : '🟢'} <b>{r.event_name || e.event_name}</b></div>
      <div className="tg-block">
        <L i="👤" v={known ? name : 'Guest'} />
        <L i="🆔" k="User ID" v={pick('user_id', 'userId')} />
        <L i="📞" k="Phone" v={pick('phone_no', 'phone')} />
        <L i="🧩" k="Session ID" v={pick('session_id', 'sessionId')} />
        <L i="🆔" k="Visitor ID" v={pick('visitor_id', 'visitorId')} />
        <L i="📍" v={place} />
        <L i="🌐" k="IP" v={pick('ip_address', 'ip')} />
        <L i="📱" v={device} />
        <L i="🌎" k="Language" v={pick('language')} />
        <L i="⏰" v={pick('time_ist', 'time') || tod(e.at)} />
      </div>
      <div className="tg-block">
        <L i="📄" k="Page" v={pick('page_link', 'page')} />
        <L i="🔗" k="Referrer" v={pick('referrer')} />
        <L i="💬" k="Value" v={valueLine} />
      </div>
      {hasAnswer && (
        <div className="tg-block">
          <L i="🧾" k="Quiz Answer" v={flat.quizAnswerSummary || `${tgVal(flat.question)}: ${tgVal(flat.answer)}`} />
          <L i="📝" k="Question" v={flat.question} />
          <L i="✅" k="Answer" v={flat.answer} />
          <L i="🔢" k="Step" v={flat.step} />
          <L i="🏷" k="Answer Type" v={flat.answerType} />
          <L i="📌" k="Field" v={flat.field} />
        </div>
      )}
      {hasProduct && (
        <div className="tg-block">
          <L i="🛒" k="Product" v={product} />
          <L i="🏷" k="Brand" v={flat.brand} />
          <L i="🆔" k="Product ID" v={pick('productId', 'product_id')} />
          <L i="💰" k="Price" v={flat.price} />
          <L i="📦" k="Section" v={flat.section} />
          {has(quiz) && <L i="🧪" k="Skin Quiz" v={quiz === 'filled' ? 'Filled ✅' : quiz === 'old_quiz' ? 'Old quiz, retake needed ⚠️' : 'Not filled ❌'} />}
          {has(quiz) && has(score) && <L i="🎯" k="Match Score" v={score === 'not_suggested' ? 'Not suggested' : score === 'not_scorable' ? "Can't be scored" : score} />}
        </div>
      )}
      {hasCart && (
        <div className="tg-block">
          <L i="🛒" k="Cart Items" v={Array.isArray(flat.cartItems) ? flat.cartItems.map((c) => (c && typeof c === 'object' ? c.name || c.productName || JSON.stringify(c) : c)).join(', ') : flat.cartItems} />
          <L i="💰" k="Cart Total" v={flat.cartTotal} />
        </div>
      )}
    </div>
  )
}

/** Details: the event as its Telegram message, with every recorded field one click away. */
function EventDetails({ e, fields }) {
  const tg = Boolean(e.raw?.event_name)  // a Roop chat row has no event record
  const [view, setView] = useState(tg ? 'telegram' : 'fields')
  return (
    <div className="ev-panel">
      {tg && (
        <div className="chip-row" style={{ marginBottom: 8 }}>
          <button type="button" className={`chip ${view === 'telegram' ? 'on' : ''}`} onClick={() => setView('telegram')}>Telegram view</button>
          <button type="button" className={`chip ${view === 'fields' ? 'on' : ''}`} onClick={() => setView('fields')}>All fields</button>
        </div>
      )}
      {view === 'telegram' ? <TelegramCard e={e} /> : <Pairs rows={fields} />}
    </div>
  )
}

/** An event's stored record as JSON (what the tracker sent), with the readable view one click away. */
function RawData({ e, panelRef }) {
  const [view, setView] = useState(e.raw ? 'json' : 'plain')
  const text = e.raw ? JSON.stringify(e.raw, null, 2) : ''
  const det = e.details || []
  return (
    <div ref={panelRef} className="ev-panel">
      <div className="chip-row" style={{ marginBottom: 8 }}>
        {e.raw && <button type="button" className={`chip ${view === 'json' ? 'on' : ''}`} onClick={() => setView('json')}>JSON</button>}
        <button type="button" className={`chip ${view === 'plain' ? 'on' : ''}`} onClick={() => setView('plain')}>Readable</button>
        {e.raw && <CopyBtn text={text} title="Copy this event's JSON" />}
      </div>
      {view === 'json'
        ? <pre className="mono">{text}</pre>
        : det.length ? <Pairs rows={det} /> : <span className="muted">Nothing else was recorded.</span>}
    </div>
  )
}


/** Every field of an event's stored record as name / value pairs, the same information the Raw data view holds (nothing hidden, nothing cut short).
 *  Payload fields first (group 'Event data'), then the record's own columns (group 'Event record'). */
const human = (k) => String(k).replace(/[_\s]+/g, ' ').replace(/(?<=[a-z])(?=[A-Z])/g, ' ').trim().replace(/^./, (c) => c.toUpperCase())
const shownValue = (v) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'string' ? v : String(v))
function leaves(v, path, out) {
  if (Array.isArray(v)) {
    if (v.every((x) => x === null || typeof x !== 'object')) out.push({ path, v: v.length ? v.map(shownValue).join(', ') : '–' })
    else v.forEach((x, i) => leaves(x, [...path, `#${i + 1}`], out))
  } else if (v && typeof v === 'object') {
    const keys = Object.keys(v)
    if (!keys.length) out.push({ path, v: '–' })
    keys.forEach((k) => leaves(v[k], [...path, k], out))
  } else out.push({ path, v: shownValue(v) })
}
export function allFields(raw) {
  if (!raw) return []
  const { extra_data: x, ...columns } = raw
  const data = []
  if (x && typeof x === 'object' && !Array.isArray(x)) {
    const { rawBody, ...top } = x
    leaves(top, [], data)
    if (rawBody && typeof rawBody === 'object') {  // the tracker repeats part of the payload in rawBody: show a field once when both copies agree
      const have = new Map(data.map((d) => [d.path.join('\u0000'), d.v]))
      const inner = []
      leaves(rawBody, [], inner)
      for (const d of inner) {
        const id = d.path.join('\u0000')
        if (have.has(id)) { if (have.get(id) !== d.v) data.push({ path: ['rawBody', ...d.path], v: d.v }) } else data.push(d)
      }
    }
  } else if (x !== undefined && x !== null) data.push({ path: ['extra_data'], v: shownValue(typeof x === 'string' ? x : JSON.stringify(x)) })
  const record = []
  leaves(columns, [], record)
  const tag = (list, group) => list.map((d) => ({ k: d.path.map(human).join(' › '), v: d.v, group }))
  return [...tag(data, 'Event data'), ...tag(record, 'Event record')]
}

/** Name / value pairs, one per line (a row with a new `group` starts under that heading). */
function Pairs({ rows }) {
  return <dl className="kv">{rows.map((d, i) => <Fragment key={`${d.k}-${i}`}>{d.group && d.group !== rows[i - 1]?.group && <dt className="kv-group">{d.group}</dt>}<dt>{d.k}</dt><dd>{d.v}</dd></Fragment>)}</dl>
}

/** The session's events as a table, the way the roopsee.com admin analytics shows them: # · Time · Gap · Page · What happened · Detail, with group chips and counts. */
export function SessionEventsTable({ events, query, onQuery, follow = false, fresh }) {
  // follow: the events of a live session keep arriving. New rows are added without moving the list, and the list follows them only when it was already at the bottom.
  const box = useRef(null)
  const atEnd = useRef(true)
  const [cat, setCat] = useState('all')
  const [tech, setTech] = useState(true)
  const [own, setOwn] = useState('')
  const [open, setOpen] = useState({})  // row number -> 'details' | 'raw'
  const [rawTarget, setRawTarget] = useState(null)
  const [compare, setCompare] = useState(null)  // the product and moment whose price comparison is open
  const closeCompare = useCallback(() => setCompare(null), [])
  const rawPanel = useRef(null)
  const q = query ?? own
  const setQ = onQuery ?? setOwn
  useEffect(() => {
    if (rawTarget != null && rawPanel.current) rawPanel.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [rawTarget])
  // Keep the table data referentially stable while a detail panel opens. The shared
  // Table resets its internal scroll position when its rows change, so rebuilding
  // this array for an expand/collapse click made the event list jump to the top.
  const all = useMemo(() => {
    let prev = null
    return (events || []).map((e, i) => {
      const t = new Date(e.at).getTime()
      const gap = prev == null ? 0 : Math.max(0, Math.round((t - prev) / 1000))
      prev = t
      return { e, n: i + 1, gap, cat: eventCategory(e) }
    })
  }, [events])
  const words = useMemo(() => norm(q).split(' ').filter(Boolean), [q])
  const rows = useMemo(() => all.filter((r) => (cat === 'all' || r.cat === cat) && (!words.length || matches(r.e, words))), [all, cat, words])
  const resetKey = `${cat}|${words.join(' ')}|${follow ? '' : events?.length ?? 0}|${all[0]?.e.at ?? ''}`  // a live list is not reset to the top by a new row
  useEffect(() => {
    if (!follow) return undefined
    const el = box.current?.querySelector('.table-wrap.scroll')
    if (!el) return undefined
    const upd = () => { atEnd.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 48 }
    upd()
    el.addEventListener('scroll', upd, { passive: true })
    return () => el.removeEventListener('scroll', upd)
  }, [follow, events?.length])  // the table box is drawn again when the list first has rows
  useLayoutEffect(() => {
    if (!follow || !atEnd.current) return
    const el = box.current?.querySelector('.table-wrap.scroll')
    if (el) el.scrollTop = el.scrollHeight
  }, [follow, rows.length])
  if (!events || !events.length) return <div className="empty">No events recorded</div>
  const counts = {}
  for (const r of all) counts[r.cat] = (counts[r.cat] || 0) + 1
  const toggle = (n, what) => {
    const next = open[n] === what ? null : what
    setOpen((p) => ({ ...p, [n]: next }))
    setRawTarget(next === 'raw' ? n : null)
  }
  const pairs = (e) => { const all = allFields(e.raw); return all.length ? all : e.params?.length ? e.params : e.details || [] }  // Details holds all that Raw data does
  const button = (n, what, text) => (
    <button type="button" className={`row-btn no-copy${open[n] === what ? ' on' : ''}`} onClick={() => toggle(n, what)} aria-expanded={open[n] === what}>{text}</button>
  )
  return (
    <div ref={box}>
      <div className="tl-tools">
        {[{ id: 'all', label: 'All', n: all.length }, ...CATS.filter((c) => counts[c.id]).map((c) => ({ ...c, n: counts[c.id] }))].map((c) => (
          <button key={c.id} type="button" className={`chip ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>{c.label} <b>{c.n}</b></button>
        ))}
      </div>
      <div className="tl-tools">
        <input className="field search-field" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events, e.g. address, add to cart…" aria-label="Search events" />
        <label className="toggle"><input type="checkbox" checked={tech} onChange={(e) => setTech(e.target.checked)} /> Show technical names</label>
        <span className="muted">{rows.length === all.length ? `${all.length} events` : `${rows.length} of ${all.length} events`}</span>
        {(words.length > 0 || cat !== 'all') && <button type="button" className="btn small" onClick={() => { setQ(''); setCat('all') }}>Clear</button>}
      </div>
      <Table scroll rows={rows} resetKey={resetKey} empty="No event matches." rowClass={(r) => `${r.e.event_key ? 'key-row' : ''}${fresh?.has(r.e.id) ? ' row-new' : ''}`.trim()}
        expanded={(r) => (open[r.n] === 'prices' && r.e.products ? <div className="ev-panel"><div className="muted" style={{ marginBottom: 6 }}>Compare the price of:</div>{r.e.products.map((p) => <div key={p.product_id}><button type="button" className="row-btn" onClick={() => setCompare({ ...p, at: r.e.at })}>{p.name}</button></div>)}</div> : open[r.n] === 'raw' ? <RawData e={r.e} panelRef={r.n === rawTarget ? rawPanel : null} /> : open[r.n] === 'details' ? <EventDetails e={r.e} fields={pairs(r.e)} /> : null)} cols={[
        { label: '#', cls: 'muted', render: (r) => r.n },
        { label: 'Time', cls: 'nw', render: (r) => tod(r.e.at) },
        { label: 'Gap', cls: 'nw muted', render: (r) => gapText(r.gap) },
        { label: 'Page', cls: 'nw', render: (r) => (r.e.page_type ? cap(r.e.page_type) : r.e.path ? <span className="mono">{pretty(r.e.path).slice(0, 24)}</span> : '–') },
        { label: 'What happened', render: (r) => (r.cat === 'roop' ? <span>💬 {tech ? <span className="mono"><b>{r.e.event_name}</b></span> : <b>Message to Roop</b>}</span>
          : <>{tech ? <span className="mono"><b>{r.e.event_name}</b></span> : <b>{label(r.e)}</b>}{r.e.did && <div className="ev-did" title={r.e.did}>{r.e.did}</div>}</>) },
        { label: 'Score', num: true, render: (r) => (r.e.score != null ? <b title={r.e.score_from ? `Not sent with this event: taken from the earlier ${r.e.score_from} of the same product in this visit` : 'Product match score'}>{r.e.score}{r.e.score_from ? <span className="muted">*</span> : null}</b> : r.e.score_note ? <span className="muted">{r.e.score_note}</span> : <span className="muted">–</span>) },
        { label: 'Detail', cls: 'nw', render: (r) => {
          const ps = pairs(r.e)
          const raw = r.e.raw || (r.e.details || []).length > 0
          const products = r.e.products || []
          if (!ps.length && !raw && !products.length) return <span className="muted">–</span>
          return (
            <span className="row-btns">
              {ps.length > 0 && button(r.n, 'details', 'Details')}
              {raw && button(r.n, 'raw', 'Raw data')}
              {products.length === 1 && <button type="button" className="row-btn no-copy" onClick={() => setCompare({ ...products[0], at: r.e.at })} title={`Compare prices of ${products[0].name}`}>Compare prices</button>}
              {products.length > 1 && button(r.n, 'prices', `Compare prices (${products.length})`)}
              <span hidden>{ps.map((p) => `${p.k}: ${p.v}`).join('; ')}</span>
            </span>
          )
        } },
      ]} />
      {compare && <EventPrices target={compare} onClose={closeCompare} />}
    </div>
  )
}

/** Saved addresses on the account, plus the pincodes / places typed or picked during one session. */
export function AddressCard({ data, title = 'Address' }) {
  const saved = data?.saved || []
  const entered = data?.entered || []
  if (!saved.length && !entered.length) return <Card title={title}><div className="muted">No saved address, and none entered in this session.</div></Card>
  const savedPins = new Set(saved.map((a) => a.pincode))
  return (
    <Card title={title}>
      {saved.length > 0 && <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Saved on the account ({saved.length})</div>}
      {saved.map((a) => {
        const line = [a.delivery_address, a.nearby_landmark && `Near ${a.nearby_landmark}`, [a.city, a.state].filter(Boolean).join(', '), a.pincode].filter(Boolean).join(', ')
        const extra = a.formatted_address && !line.toLowerCase().includes(a.formatted_address.toLowerCase()) ? a.formatted_address : null
        return (
          <div key={a.id} style={{ marginBottom: 10 }}>
            <div>{a.is_default && <Badge tone="good">default</Badge>} <b>{a.full_name || 'No name given'}</b>{a.phone ? <span className="muted mono"> · {a.phone}</span> : null}</div>
            <div style={{ marginTop: 2 }}>{line || '–'}</div>
            {extra && <div className="muted" style={{ fontSize: 12 }}>Map location: {extra}</div>}
            {a.email && <div className="muted" style={{ fontSize: 12 }}>{a.email}</div>}
            <div className="muted" style={{ fontSize: 12 }}>saved {dt(a.created_at)}{a.updated_at && a.updated_at !== a.created_at ? ` · edited ${dt(a.updated_at)}` : ''}{a.location_source ? ` · via ${a.location_source.replace(/_/g, ' ')}` : ''}{a.latitude != null && a.longitude != null ? ` · ${a.latitude.toFixed(4)}, ${a.longitude.toFixed(4)}` : ''}</div>
          </div>
        )
      })}
      {entered.length > 0 && <div className="muted" style={{ fontSize: 12, margin: '6px 0 4px' }}>Pincodes entered in this session</div>}
      {[...new Set(entered.map((e) => e.pincode))].map((pin) => {
        const evs = entered.filter((e) => e.pincode === pin)
        return (
          <div key={pin} style={{ marginBottom: 6 }}>
            <span className="mono"><b>{pin}</b></span> {savedPins.has(pin) ? <Badge tone="good">matches saved</Badge> : null}
            <div className="muted" style={{ fontSize: 12 }}>{evs.map((e) => `${e.event_name.replace(/_/g, ' ')}${e.n > 1 ? ` ×${e.n}` : ''} (${tod(e.first_at)})`).join(' → ')}</div>
          </div>
        )
      })}
    </Card>
  )
}

/** Journey as small chips: "Product view → Add to cart → Checkout". */
export function Journey({ keyEvents }) {
  if (!keyEvents) return <span className="muted">no key action</span>
  const hot = new Set(['add_to_cart', 'checkout_view', 'pay_started', 'order_placed'])
  return (
    <span className="jchips">
      {keyEvents.split(' > ').map((k) => <span key={k} className={`jchip ${hot.has(k) ? 'hot' : ''}`}>{KEY_LABEL[k] || k}</span>)}
    </span>
  )
}

export function Facts({ rows }) {
  return (
    <dl className="facts">
      {rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => <><dt key={`k-${k}`}>{k}</dt><dd key={`v-${k}`}>{v}</dd></>)}
    </dl>
  )
}

export function CopyBtn({ text, title = 'Copy' }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="icon-btn" title={title} aria-label={title}
      onClick={() => { navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200) }).catch(() => {}) }}>
      <Icon name={done ? 'check' : 'copy'} size={16} />
    </button>
  )
}

/** Remove this person / browser / IP / phone from the analytics (adds a rule on the Exclusions tab). */
export function ExcludeMenu({ items }) {
  const { exclude, msg } = useQuickExclude()
  const usable = items.filter((i) => i.value)
  return (
    <Popover align="right" width={320} trigger={({ open, toggle }) => (
      <button type="button" className="pill-btn" aria-expanded={open} onClick={toggle}><Icon name="ban" size={18} />Exclude…</button>
    )}>
      <div className="pop-title">Remove from analytics</div>
      {usable.map((i) => (
        <button key={i.label} type="button" className="pop-item" onClick={() => exclude(i.kind, i.value, i.note || 'from profile page')}>
          <span>{i.label}</span><small className="muted mono">{String(i.value).slice(0, 16)}</small>
        </button>
      ))}
      {msg && <div className="muted" style={{ padding: '6px 10px', fontSize: 12 }}>{msg}</div>}
      <div className="pop-sep" />
      <div className="muted" style={{ padding: '2px 10px 6px', fontSize: 12 }}>Editable any time on the Exclusions tab.</div>
    </Popover>
  )
}
