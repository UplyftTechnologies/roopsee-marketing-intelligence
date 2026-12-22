/** Time series for the Ad trends tab: lists of days, weeks, and the counts of several ads added up.
 *  Pure functions with no imports, so they can be tested on their own (series.test.js).
 *  A "row" is an object of counts (spend, impressions, link_clicks, visits, ...). Rates and costs are never stored: a metric's value() is
 *  worked out from a row that already holds the summed counts, so a week or several ads together are right, never an average of averages. */

const DAY_MS = 86400000
const parse = (iso) => new Date(`${iso}T00:00:00Z`)
export const isoOf = (d) => d.toISOString().slice(0, 10)
export const addDays = (iso, n) => isoOf(new Date(parse(iso).getTime() + n * DAY_MS))

/** Every day from `from` to `to`, both included, as YYYY-MM-DD. */
export function dayList(from, to) {
  if (!from || !to || from > to) return []
  const out = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

/** The Monday of a day's week. */
export const weekStart = (iso) => addDays(iso, -((parse(iso).getUTCDay() + 6) % 7))

/** Days grouped as they are drawn: each day alone, or Monday-to-Sunday weeks (the first and last may be partial: `partial`). */
export function buckets(dates, grain) {
  if (grain !== 'week') return dates.map((d) => ({ key: d, from: d, to: d, dates: [d], partial: false }))
  const out = []
  for (const d of dates) {
    const key = weekStart(d)
    const last = out[out.length - 1]
    if (last && last.key === key) { last.dates.push(d); last.to = d } else out.push({ key, from: d, to: d, dates: [d], partial: false })
  }
  return out.map((b) => ({ ...b, partial: b.dates.length < 7 }))
}

/** One row with every count of `rows` added up. */
export function sumRows(rows) {
  const out = {}
  for (const r of rows) for (const k in r) if (typeof r[k] === 'number') out[k] = (out[k] || 0) + r[k]
  return out
}

/** An ad's days as a lookup: date -> row. */
export const byDate = (ad) => new Map(ad.days.map((d) => [d.date, d]))

/** The counts of all `lookups` (one per ad) over `dates`, added up. */
export function rowOver(lookups, dates) {
  const rows = []
  for (const l of lookups) for (const d of dates) { const r = l.get(d); if (r) rows.push(r) }
  return sumRows(rows)
}

/** The smallest sample, per day, below which a rate or a cost is too shaky to read (the point is drawn hollow). A week allows seven times as much. */
export const THIN = { impressions: 200, link_clicks: 10, visits: 10, quiz_started: 5 }

/** True when the row behind a rate or cost holds too little for it to mean much. `days` = how many days the row covers. */
export function isThin(metric, row, days = 1) {
  if (!metric.base || !(metric.base in THIN)) return false
  return (row[metric.base] || 0) < THIN[metric.base] * days
}

/** The counts of `lookups` over each bucket: worked out once, then every measure is read from the same rows. */
export const rowsOver = (lookups, bucketList) => bucketList.map((b) => rowOver(lookups, b.dates))

/** A measure across the buckets, from rows made by rowsOver: [{ key, from, to, partial, v, thin }]. v is null when there is nothing to divide by. */
export function pointsOf(metric, rows, bucketList) {
  return bucketList.map((b, i) => {
    const v = metric.value(rows[i])
    const ok = v != null && !Number.isNaN(v)
    return { key: b.key, from: b.from, to: b.to, partial: b.partial, v: ok ? v : null, thin: ok && isThin(metric, rows[i], b.dates.length) }
  })
}

/** The metric across the buckets, for one set of ads. */
export const seriesFor = (metric, lookups, bucketList) => pointsOf(metric, rowsOver(lookups, bucketList), bucketList)

/** The longest period the tab will load: a longer one is cut to its last MAX_DAYS days. */
export const MAX_DAYS = 400
/** The quick ranges offered on the timeline, in days. */
export const PRESETS = [7, 14, 30, 60, 90]

/** How many days from `from` to `to`, both included. */
export const spanDays = (from, to) => Math.round((parse(to).getTime() - parse(from).getTime()) / DAY_MS) + 1

/** The days a timeline setting stands for: { from, to }, or null to follow the dates chosen for the whole page.
 *  tl = { mode: 'page' | '7' | '14' | ... | 'custom', from, to }; a quick range ends today; a custom one may be typed the wrong way round. */
export function resolveRange(tl, today) {
  if (!tl || tl.mode === 'page') return null
  let from
  let to
  if (tl.mode === 'custom') {
    if (!tl.from || !tl.to) return null
    ;[from, to] = tl.from <= tl.to ? [tl.from, tl.to] : [tl.to, tl.from]
    if (to > today) to = today
    if (from > to) from = to
  } else {
    const n = Number(tl.mode)
    if (!n) return null
    to = today
    from = addDays(today, -(n - 1))
  }
  if (spanDays(from, to) > MAX_DAYS) from = addDays(to, -(MAX_DAYS - 1))
  return { from, to }
}

/** The period of the same length before (dir -1) or after (dir 1) `range`, never later than today. */
export function shiftRange(range, dir, today) {
  const n = spanDays(range.from, range.to)
  let from = addDays(range.from, dir * n)
  let to = addDays(range.to, dir * n)
  if (to > today) { to = today; from = addDays(today, -(n - 1)) }
  return { from, to }
}
