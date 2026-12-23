import { useMemo, useState } from 'react'
import { num, pct, usePersisted } from '../api'
import { Card } from '../ui'
import { half, hour12, minuteOfDay } from './days'

/** The three ad levels, each with its own colour. `key` is the value the Real Time "Source & place" filter matches on (id first, else the name). */
const LEVELS = [
  { id: 'campaign', label: 'Campaigns', one: 'Campaign', color: 'var(--series-1)', key: (r) => r.campaign_id || r.campaign, name: (r) => r.campaign || r.campaign_id, parent: () => null },
  { id: 'adset', label: 'Ad sets', one: 'Ad set', color: 'var(--series-7)', key: (r) => r.adset_id || r.adset, name: (r) => r.adset || r.adset_id, parent: (r) => r.campaign },
  { id: 'ad', label: 'Ads', one: 'Ad', color: 'var(--series-2)', key: (r) => r.ad_id || r.ad, name: (r) => r.ad || r.ad_id, parent: (r) => r.adset },
]
const TOP = 8
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hourText = (h) => `${hour12(h)} ${half(h)}`

/** One level's items: sessions, carts, checkouts, orders and sessions started per hour (India time), most sessions first. */
function group(rows, level) {
  const by = new Map()
  for (const r of rows) {
    const k = level.key(r)
    if (!k) continue
    let g = by.get(k)
    if (!g) {
      g = { key: k, name: level.name(r), parent: level.parent(r), sessions: 0, live: 0, carts: 0, checkouts: 0, orders: 0, hours: new Array(24).fill(0) }
      by.set(k, g)
    }
    g.sessions += 1
    g.live += r.live ? 1 : 0
    g.carts += r.cart ? 1 : 0
    g.checkouts += r.checkout ? 1 : 0
    g.orders += r.ordered ? 1 : 0
    g.hours[Math.floor(minuteOfDay(r.started_at) / 60)] += 1
  }
  return [...by.values()].sort((a, b) => b.orders - a.orders || b.sessions - a.sessions || String(a.name).localeCompare(String(b.name)))
}

/** 24 small cells, one per hour: the stronger the colour, the more sessions started in it. Hours still to come today are left hollow. */
function HourStrip({ hours, color, nowHour }) {
  const max = Math.max(1, ...hours)
  return (
    <div className="as-hours" aria-hidden="true">
      {HOURS.map((h) => (
        <i key={h} className={h > nowHour ? 'later' : ''} title={`${hourText(h)}: ${hours[h]} session${hours[h] === 1 ? '' : 's'}`}
          style={hours[h] ? { background: `color-mix(in srgb, ${color} ${Math.round(18 + 82 * (hours[h] / max))}%, transparent)` } : undefined} />
      ))}
    </div>
  )
}

/** A ranked list for one level. Items that got an order are lit up in green and listed first. */
function LevelList({ level, items, total, chosen, onPick, nowHour }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, TOP)
  const max = Math.max(1, ...items.map((g) => g.sessions))
  const won = items.filter((g) => g.orders).length
  return (
    <div className="as-col" style={{ '--as-c': level.color }}>
      <div className="as-col-head">
        <span className="as-dot" />
        <b>{level.label}</b>
        <span className="muted">{num(items.length)} with sessions{won ? ' · ' : ''}</span>
        {won > 0 && <span className="as-won-pill">{won} got orders</span>}
      </div>
      {!items.length ? <div className="muted as-empty">No sessions from {level.label.toLowerCase()} yet.</div> : (
        <ol className="as-list">
          {shown.map((g, i) => (
            <li key={g.key}>
              <button type="button" className={`as-item${g.orders ? ' won' : ''}${chosen === g.key ? ' on' : ''}`} onClick={() => onPick(level.id, chosen === g.key ? '' : g.key)}
                title={`${g.name}${g.parent ? `\nin ${g.parent}` : ''}\n${chosen === g.key ? 'Click to stop filtering by it' : 'Click to show only its sessions below'}`}>
                <span className="as-rank">{i + 1}</span>
                <span className="as-body">
                  <span className="as-name-row">
                    <span className="as-name">{g.name}</span>
                    {g.orders > 0 && <span className="as-order-badge">★ {g.orders} order{g.orders === 1 ? '' : 's'}</span>}
                  </span>
                  {g.parent && <span className="as-parent">{g.parent}</span>}
                  <span className="as-bar-row">
                    <span className="as-bar"><span style={{ width: `${(100 * g.sessions) / max}%` }} /></span>
                    <b className="as-n">{num(g.sessions)}</b>
                    <span className="as-share muted">{pct(total ? g.sessions / total : 0, 0)}</span>
                  </span>
                  <span className="as-meta">
                    {g.live > 0 && <span className="as-tag live">{g.live} live</span>}
                    {g.carts > 0 && <span className="as-tag">{g.carts} cart</span>}
                    {g.checkouts > 0 && <span className="as-tag">{g.checkouts} checkout</span>}
                    <HourStrip hours={g.hours} color={g.orders ? 'var(--good)' : level.color} nowHour={nowHour} />
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {items.length > TOP && <button type="button" className="btn small as-more" onClick={() => setAll(!all)}>{all ? 'Show top 8' : `Show all ${items.length}`}</button>}
    </div>
  )
}

/** Real Time's Stats: how many sessions each campaign, ad set and ad brought on the day on screen, hour by hour, and which of them got the orders.
 *  Built from the sessions the table shows (its filters, chips and search apply), internal traffic left out as in the totals. */
export default function AdStats({ rows, today, nowMinute, details, onPick, cut }) {
  const [open, setOpen] = usePersisted('realtime.adstats.open', true)
  const real = useMemo(() => rows.filter((r) => !r.is_excluded), [rows])
  const fromAds = useMemo(() => real.filter((r) => r.campaign || r.campaign_id || r.adset || r.adset_id || r.ad || r.ad_id), [real])
  const levels = useMemo(() => LEVELS.map((l) => ({ level: l, items: group(fromAds, l) })), [fromAds])
  const orders = useMemo(() => fromAds.filter((r) => r.ordered), [fromAds])
  const paths = useMemo(() => {  // each campaign → ad set → ad route that ordered, once, with how many orders
    const by = new Map()
    for (const r of orders) {
      const p = [r.campaign || r.campaign_id, r.adset || r.adset_id, r.ad || r.ad_id]
      const k = p.join('\u0000')
      by.set(k, { p, n: (by.get(k)?.n || 0) + 1, who: [...(by.get(k)?.who || []), r.who] })
    }
    return [...by.values()].sort((a, b) => b.n - a.n)
  }, [orders])
  const allOrders = real.filter((r) => r.ordered).length
  const nowHour = today ? Math.floor(nowMinute / 60) : 23
  const peak = useMemo(() => {
    const h = new Array(24).fill(0)
    for (const r of fromAds) h[Math.floor(minuteOfDay(r.started_at) / 60)] += 1
    const top = h.indexOf(Math.max(...h))
    return h[top] ? { hour: top, n: h[top] } : null
  }, [fromAds])

  const tiles = [
    ...levels.map(({ level, items }) => ({ label: level.label, value: items.length, note: `${items.filter((g) => g.orders).length} with orders`, color: level.color })),
    { label: 'Sessions from ads', value: fromAds.length, note: `${pct(real.length ? fromAds.length / real.length : 0, 0)} of ${num(real.length)} sessions`, color: 'var(--series-4)' },
    { label: 'Orders from ads', value: orders.length, note: allOrders ? `${num(orders.length)} of ${num(allOrders)} orders${peak ? ` · busiest ${hourText(peak.hour)}` : ''}` : peak ? `busiest hour ${hourText(peak.hour)}` : 'none yet', color: 'var(--good)', won: orders.length > 0 },
  ]

  return (
    <Card title="Ad stats" right={<button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>} sub={`Sessions from each campaign, ad set and ad ${today ? 'today' : 'on this day'}, with sessions started per hour (India time). Green marks the ones that got an order. Click one to show only its sessions below.${cut ? ' Counted from the latest sessions only.' : ''}`}>
      {open && <>
      <div className="as-tiles">
        {tiles.map((t) => (
          <div key={t.label} className={`as-tile${t.won ? ' won' : ''}`} style={{ '--as-c': t.color }}>
            <span className="as-tile-label">{t.label}</span>
            <span className="as-tile-value">{num(t.value)}</span>
            <span className="as-tile-note">{t.note}</span>
          </div>
        ))}
      </div>

      {paths.length > 0 && (
        <div className="as-wins">
          <div className="as-wins-title">★ Orders came from</div>
          {paths.map(({ p, n, who }) => (
            <div key={p.join('|')} className="as-path" title={`Ordered by: ${who.join(', ')}`}>
              {p.map((x, i) => (
                <span key={LEVELS[i].id} className="as-step" style={{ '--as-c': LEVELS[i].color }}>
                  <small>{LEVELS[i].one}</small>{x || <span className="muted">not in link</span>}
                </span>
              ))}
              <span className="as-path-n">{n} order{n === 1 ? '' : 's'}</span>
            </div>
          ))}
        </div>
      )}

      <div className="as-cols">
        {levels.map(({ level, items }) => (
          <LevelList key={level.id} level={level} items={items} total={fromAds.length} chosen={details[level.id] || ''} onPick={onPick} nowHour={nowHour} />
        ))}
      </div>
      <div className="as-axis muted">Each strip is the day hour by hour, 12 am to 11 pm: the darker the cell, the more sessions started then.{today ? ' Hollow cells are hours still to come.' : ''}</div>
      </>}
    </Card>
  )
}
