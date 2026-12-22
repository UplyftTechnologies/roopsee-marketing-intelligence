/** The written analysis on the Ad trends tab: what changed, what looks wrong, how one measure behaved, which ad carries a total.
 *  Rules, not guesses: every sentence comes from a number on screen. Pure functions (analysis.test.js).
 *
 *  `rowOf(dates)` is the counts of the chosen ads over those days, added up (see series.rowOver).
 *  A metric is { id, kind, lower, base, value(row) } as in map/metrics.js. */
import { isThin } from './series.js'

/** More of these is neither good nor bad by itself. */
export const NEUTRAL = new Set(['spend', 'impressions', 'reach', 'clicks', 'link_clicks'])
const MONEY = new Set(['spend', 'value', 'revenue'])

/** Which way is good: 'up', 'down', or 'neutral'. */
export const goodWhen = (m) => (m.lower ? 'down' : NEUTRAL.has(m.id) ? 'neutral' : 'up')

/** The last n days against the n before them (7 and 7 when there are 14 days to use, else as many as fit, at least 3). null when there is too little. */
export function windowsOf(dates) {
  if (dates.length < 6) return null
  const n = Math.min(7, Math.floor(dates.length / 2))
  return { n, cur: dates.slice(-n), prev: dates.slice(-2 * n, -n) }
}

/** A rate or a cost needs a few events behind it, not only impressions: three finished quizzes against ten is noise, not a trend. */
const MIN_EVENTS = 5
const enoughBehind = (m, row) => !m.bottom || (m.bottom === 'spend' ? (row.spend || 0) >= 100 : m.bottom === 'impressions' || (row[m.bottom] || 0) >= MIN_EVENTS)

const tone = (m, rel) => {
  if (rel == null || Math.abs(rel) < 0.02) return ''
  const g = goodWhen(m)
  return g === 'neutral' ? '' : (rel > 0) === (g === 'up') ? 'good' : 'bad'
}

/** One measure, this window against the last: { cur, prev, rel, ok, tone }. ok = both windows are big enough to compare. */
export function changeOf(m, rowOf, win) {
  const a = rowOf(win.cur)
  const b = rowOf(win.prev)
  const cur = m.value(a)
  const prev = m.value(b)
  const volume = m.kind === 'count' ? Math.max(cur || 0, prev || 0) >= (MONEY.has(m.id) ? 100 : 5) : !isThin(m, a, win.n) && !isThin(m, b, win.n) && enoughBehind(m, a) && enoughBehind(m, b)
  const ok = cur != null && prev != null && volume
  const rel = ok && prev !== 0 ? (cur - prev) / Math.abs(prev) : null
  return { m, cur, prev, rel, ok, tone: tone(m, rel) }
}

/** The measures that moved most (10% or more), biggest first. */
export function movers(metrics, rowOf, win, limit = 10) {
  return metrics.map((m) => changeOf(m, rowOf, win)).filter((c) => c.rel != null && Math.abs(c.rel) >= 0.1)
    .sort((x, y) => Math.abs(y.rel) - Math.abs(x.rel)).slice(0, limit)
}

const div = (a, b) => (b ? a / b : null)
const rel = (cur, prev) => (cur == null || prev == null || prev === 0 ? null : (cur - prev) / Math.abs(prev))

/** Things worth a look, from the last window against the one before. `single`: the ads are one ad (reach and frequency can be read).
 *  Each is { id, tone: 'bad' | 'warn' | 'good', title, detail }. `money` formats rupees, `pct` a share (given by the page, so this file needs no imports). */
export function flagsOf(rowOf, win, { single = false, money = String, pct = String } = {}) {
  const a = rowOf(win.cur)
  const b = rowOf(win.prev)
  const out = []
  const days = `${win.n} days`
  const ctr = [div(a.link_clicks, a.impressions), div(b.link_clicks, b.impressions)]
  const cpm = [div(a.spend * 1000, a.impressions), div(b.spend * 1000, b.impressions)]
  const freq = [div(a.impressions, a.reach), div(b.impressions, b.reach)]
  const dCtr = rel(...ctr)
  const dCpm = rel(...cpm)
  const dFreq = single ? rel(...freq) : null
  if (dCtr != null && dCtr <= -0.15 && a.impressions >= 1000 && b.impressions >= 1000 && ((dCpm != null && dCpm >= 0.1) || (dFreq != null && dFreq >= 0.1))) {
    out.push({ id: 'fatigue', tone: 'bad', title: 'Possible ad fatigue',
      detail: `Click rate fell ${pct(-dCtr)} (${pct(ctr[1], 2)} to ${pct(ctr[0], 2)}) while ${dFreq != null && dFreq >= 0.1 ? `people saw it more often (frequency ${freq[1].toFixed(2)} to ${freq[0].toFixed(2)})` : `reaching 1,000 people got ${pct(dCpm)} dearer`} over the last ${days}.` })
  }
  const cpa = [div(a.spend, a.purchases), div(b.spend, b.purchases)]
  const dCpa = rel(...cpa)
  if (dCpa != null && dCpa >= 0.25 && a.purchases >= 3 && b.purchases >= 3) {
    out.push({ id: 'cpa-up', tone: 'bad', title: 'Cost per purchase rose', detail: `${money(cpa[1])} to ${money(cpa[0])} (+${pct(dCpa, 0)}) over the last ${days}, on Meta's purchase count.` })
  } else if (dCpa != null && dCpa <= -0.25 && a.purchases >= 3 && b.purchases >= 3) {
    out.push({ id: 'cpa-down', tone: 'good', title: 'Cost per purchase fell', detail: `${money(cpa[1])} to ${money(cpa[0])} (${pct(dCpa, 0)}) over the last ${days}, on Meta's purchase count.` })
  }
  if (a.spend >= 300 && !(a.atc || 0) && !(a.carts || 0) && !(a.purchases || 0)) {
    out.push({ id: 'no-results', tone: 'bad', title: 'Spending without results', detail: `${money(a.spend)} in the last ${days} with no add-to-cart or purchase, by Meta's count or yours. An ad that sends people somewhere else (an app install, a profile) can look like this: check its goal before pausing.` })
  }
  const roas = [div(a.value, a.spend), div(b.value, b.spend)]
  const dRoas = rel(...roas)
  if (dRoas != null && dRoas >= 0.25 && a.value >= 500) {
    out.push({ id: 'roas-up', tone: 'good', title: 'Return on spend improved', detail: `${roas[1].toFixed(2)}x to ${roas[0].toFixed(2)}x (+${pct(dRoas, 0)}) over the last ${days}, on Meta's purchase value.` })
  } else if (dRoas != null && dRoas <= -0.25 && b.value >= 500) {
    out.push({ id: 'roas-down', tone: 'warn', title: 'Return on spend dropped', detail: `${roas[1].toFixed(2)}x to ${roas[0].toFixed(2)}x (${pct(dRoas, 0)}) over the last ${days}, on Meta's purchase value.` })
  }
  const dSpend = rel(a.spend, b.spend)
  if (dSpend != null && dSpend >= 0.5 && a.spend - b.spend >= 200 && (dRoas == null || dRoas < 0)) {
    out.push({ id: 'spend-up', tone: 'warn', title: 'Spend jumped without a better return', detail: `${money(b.spend)} to ${money(a.spend)} (+${pct(dSpend, 0)}) over the last ${days}, and return on spend did not improve.` })
  }
  return out
}

const weekdayOf = (iso) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7  // 0 = Monday
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** How one measure behaved over `dates`:
 *  { overall, first, second, halves (relative change), best, worst ({date, v}), weekday ({best, worst, ratio} or null) }. */
export function describeMetric(m, rowOf, dates) {
  const overall = m.value(rowOf(dates))
  const half = Math.floor(dates.length / 2)
  const mid = half >= 3 ? [rowOf(dates.slice(0, half)), rowOf(dates.slice(-half))] : null
  const first = mid ? m.value(mid[0]) : null
  const second = mid ? m.value(mid[1]) : null
  const enough = mid && (m.kind === 'count' ? Math.max(first || 0, second || 0) >= (MONEY.has(m.id) ? 100 : 5) : !isThin(m, mid[0], half) && !isThin(m, mid[1], half) && enoughBehind(m, mid[0]) && enoughBehind(m, mid[1]))
  const days = []
  for (const d of dates) {
    const row = rowOf([d])
    const v = m.value(row)
    if (v == null || Number.isNaN(v) || isThin(m, row) || !(row.spend > 0)) continue  // a day with no spend says nothing about an ad's results
    days.push({ date: d, v })
  }
  const pick = (better) => days.reduce((x, y) => (x == null || better(y.v, x.v) ? y : x), null)
  const best = pick((a, b) => (m.lower ? a < b : a > b))
  const worst = pick((a, b) => (m.lower ? a > b : a < b))
  let weekday = null
  if (dates.length >= 14) {
    const per = WEEKDAYS.map((_, w) => {
      const ds = dates.filter((d) => weekdayOf(d) === w)
      const row = rowOf(ds)
      return { w, v: ds.length ? m.value(row) : null, ok: ds.length >= 2 && !isThin(m, row, ds.length) }
    }).filter((x) => x.ok && x.v != null && x.v > 0)
    if (per.length >= 5) {
      const hi = per.reduce((x, y) => (y.v > x.v ? y : x))
      const lo = per.reduce((x, y) => (y.v < x.v ? y : x))
      if (hi.v / lo.v >= 1.3) weekday = { best: m.lower ? lo : hi, worst: m.lower ? hi : lo, ratio: hi.v / lo.v }
    }
  }
  return { overall, first, second, halves: enough ? rel(second, first) : null, best, worst, weekday, days: days.length }
}

/** One sentence on how a measure moved over a period, from describeMetric's `halves` (the second half against the first): null = too little behind it to say. */
export function halvesText(halves, days) {
  if (halves == null) return 'Too few events behind this to call a trend.'
  const share = Math.round(Math.abs(halves) * 100)
  if (share < 2) return `Steady across these ${days} days.`
  return `${halves > 0 ? 'Up' : 'Down'} ${share}% in the second half of these ${days} days.`
}

/** The one-line verdict: how many flags need a look, and how many of the measures that moved did so for the better or the worse. */
export const summaryOf = (flags, moved) => ({
  look: flags.filter((f) => f.tone === 'bad' || f.tone === 'warn').length,
  better: moved.filter((c) => c.tone === 'good').length,
  worse: moved.filter((c) => c.tone === 'bad').length,
})

/** The rows of `contribution`, best first: a count by its size; a rate or cost by what is good for it (lower for costs). Rows with nothing to read go last; ties go to the bigger spender. */
export function bestFirst(m, rows) {
  const val = (r) => (r.v == null || Number.isNaN(r.v) ? null : r.v)
  return [...rows].sort((a, b) => {
    const x = val(a)
    const y = val(b)
    if (x == null || y == null) return (x == null) - (y == null) || b.spend - a.spend
    return (m.lower ? x - y : y - x) || b.spend - a.spend
  })
}

/** Which ad carries a total. rows: each ad's value and, for counts, its share of all the ads together; `spendShare` always. */
export function contribution(m, items, rowOver, dates) {
  const rows = items.map((it) => {
    const row = rowOver([it.lookup], dates)
    return { ad: it.ad, spend: row.spend || 0, v: m.value(row), thin: m.kind !== 'count' && isThin(m, row, dates.length) }
  })
  const spend = rows.reduce((n, r) => n + r.spend, 0)
  const sum = rows.reduce((n, r) => n + (m.kind === 'count' ? r.v || 0 : 0), 0)
  return rows.map((r) => ({ ...r, spendShare: spend ? r.spend / spend : null, share: m.kind === 'count' && sum ? (r.v || 0) / sum : null }))
    .sort((x, y) => (m.kind === 'count' ? (y.v || 0) - (x.v || 0) : x.v == null ? 1 : y.v == null ? -1 : m.lower ? x.v - y.v : y.v - x.v))
}

