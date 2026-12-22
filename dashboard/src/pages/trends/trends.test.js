// Run:  node --test src/pages/trends/   (from the dashboard folder)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeOf, contribution, describeMetric, bestFirst, flagsOf, goodWhen, halvesText, movers, summaryOf, windowsOf } from './analysis.js'
import { isEmptyMeasure, matchesFind, rankByChange } from './grid.js'
import { DEFAULT_MAIN, DEFAULT_TILES, defaultExtras, extrasToShow } from './defaults.js'
import { centreOn, dragRange, indexRange, zoomOf } from './zoom.js'
import { MAX_DAYS, addDays, buckets, byDate, dayList, isThin, resolveRange, rowOver, seriesFor, shiftRange, spanDays, sumRows, weekStart } from './series.js'

const count = (id, extra = {}) => ({ id, kind: 'count', value: (r) => r[id] || 0, ...extra })
const quiz = { id: 'cp_quiz', kind: 'cost', lower: true, bottom: 'quiz_done', value: (r) => (r.quiz_done ? r.spend / r.quiz_done : null) }
const ctr = { id: 'ctr', kind: 'rate', base: 'impressions', value: (r) => (r.impressions ? r.link_clicks / r.impressions : null) }
const cpa = { id: 'cp_purchase', kind: 'cost', lower: true, value: (r) => (r.purchases ? r.spend / r.purchases : null) }
const ad = (days) => ({ days: Object.entries(days).map(([date, r]) => ({ date, ...r })) })

test('days and weeks', () => {
  assert.deepEqual(dayList('2026-11-28', '2026-12-02'), ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'])
  assert.deepEqual(dayList('2026-12-02', '2026-11-28'), [])
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(weekStart('2026-12-20'), '2026-12-14')  // a Sunday belongs to the week that began on Monday the 14th
  assert.equal(weekStart('2026-12-14'), '2026-12-14')
  const w = buckets(dayList('2026-12-10', '2026-12-22'), 'week')
  assert.deepEqual(w.map((b) => [b.key, b.dates.length, b.partial]), [['2026-12-07', 4, true], ['2026-12-14', 7, false], ['2026-12-21', 2, true]])
  assert.equal(buckets(['2026-12-10'], 'day')[0].dates.length, 1)
})

test('several ads are added up count by count, so a rate is never an average of rates', () => {
  const a = byDate(ad({ '2026-12-01': { impressions: 1000, link_clicks: 100 } }))  // 10%
  const b = byDate(ad({ '2026-12-01': { impressions: 9000, link_clicks: 90 } }))  // 1%
  const row = rowOver([a, b], ['2026-12-01', '2026-12-02'])
  assert.deepEqual([row.impressions, row.link_clicks], [10000, 190])
  assert.equal(ctr.value(row), 0.019)  // not (10% + 1%) / 2
  assert.deepEqual(sumRows([{ x: 1 }, { x: 2, y: 3 }]), { x: 3, y: 3 })
})

test('a week is worked out from its seven days', () => {
  const days = {}
  dayList('2026-12-14', '2026-12-20').forEach((d, i) => { days[d] = { impressions: 1000, link_clicks: i === 0 ? 700 : 0 } })
  const got = seriesFor(ctr, [byDate(ad(days))], buckets(dayList('2026-12-14', '2026-12-20'), 'week'))
  assert.equal(got.length, 1)
  assert.equal(got[0].v, 0.1)
  assert.equal(got[0].thin, false)
})

test('too small a sample is marked, and a day with nothing to divide by has no value', () => {
  assert.equal(isThin(ctr, { impressions: 150 }), true)
  assert.equal(isThin(ctr, { impressions: 150 }, 7), true)
  assert.equal(isThin(ctr, { impressions: 1400 }, 7), false)
  assert.equal(isThin(count('spend'), { spend: 1 }), false)
  const got = seriesFor(ctr, [byDate(ad({ '2026-12-01': { impressions: 0, link_clicks: 0 } }))], buckets(['2026-12-01', '2026-12-02'], 'day'))
  assert.deepEqual(got.map((p) => p.v), [null, null])
})

test('windows: the last days against the days before', () => {
  const dates = dayList('2026-12-01', '2026-12-20')
  const w = windowsOf(dates)
  assert.equal(w.n, 7)
  assert.deepEqual([w.cur[0], w.cur[6], w.prev[0], w.prev[6]], ['2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13'])
  assert.equal(windowsOf(dayList('2026-12-01', '2026-12-08')).n, 4)
  assert.equal(windowsOf(dayList('2026-12-01', '2026-12-05')), null)
})

const rowsFor = (curRow, prevRow, dates = dayList('2026-12-01', '2026-12-14')) => (ds) => (ds[0] === dates[7] ? curRow : ds[0] === dates[0] ? prevRow : {})
const win = windowsOf(dayList('2026-12-01', '2026-12-14'))
const rowOf = (cur, prev) => (ds) => (ds[0] === win.cur[0] ? cur : prev)

test('a change is judged good or bad by the direction that suits the measure', () => {
  const up = changeOf(count('purchases'), rowOf({ purchases: 30 }, { purchases: 20 }), win)
  assert.deepEqual([up.rel, up.tone], [0.5, 'good'])
  const dearer = changeOf(cpa, rowOf({ spend: 600, purchases: 3 }, { spend: 400, purchases: 4 }), win)
  assert.equal(dearer.tone, 'bad')
  assert.equal(changeOf(count('spend'), rowOf({ spend: 900 }, { spend: 600 }), win).tone, '')  // more spend is neither
  assert.equal(goodWhen({ id: 'bounce_rate', lower: true }), 'down')
  const tiny = changeOf(count('orders'), rowOf({ orders: 3 }, { orders: 1 }), win)  // three against one is not a trend
  assert.deepEqual([tiny.ok, tiny.rel], [false, null])
  assert.equal(changeOf(ctr, rowOf({ impressions: 100, link_clicks: 5 }, { impressions: 100, link_clicks: 1 }), win).ok, false)
})

test('a cost over only a few events is not called a trend', () => {
  const few = changeOf(quiz, rowOf({ spend: 600, quiz_done: 3 }, { spend: 600, quiz_done: 10 }), win)  // 200 a quiz against 60, on three and ten
  assert.deepEqual([few.ok, few.rel], [false, null])
  const many = changeOf(quiz, rowOf({ spend: 600, quiz_done: 6 }, { spend: 600, quiz_done: 12 }), win)
  assert.deepEqual([many.ok, many.rel, many.tone], [true, 1, 'bad'])
  assert.equal(changeOf({ id: 'roas', kind: 'ratio', bottom: 'spend', value: (r) => r.value / r.spend }, rowOf({ spend: 40, value: 80 }, { spend: 40, value: 20 }), win).ok, false)  // under 100 spent
})

test('the biggest movers come first and small moves are left out', () => {
  const rows = rowOf({ purchases: 28, impressions: 10000, link_clicks: 100, spend: 1000 }, { purchases: 20, impressions: 10000, link_clicks: 200, spend: 980 })
  const got = movers([count('purchases'), count('spend'), ctr], rows, win)
  assert.deepEqual(got.map((c) => c.m.id), ['ctr', 'purchases'])  // spend moved 2%
})

const fmt = { money: (v) => `Rs ${Math.round(v)}`, pct: (v, d = 0) => `${(v * 100).toFixed(d)}%` }

test('ad fatigue needs a falling click rate and a dearer reach', () => {
  const prev = { impressions: 20000, link_clicks: 400, spend: 200, reach: 10000 }
  const cur = { impressions: 20000, link_clicks: 240, spend: 260, reach: 8000 }
  const f = flagsOf(rowOf(cur, prev), win, { single: true, ...fmt })
  assert.equal(f.find((x) => x.id === 'fatigue').tone, 'bad')
  assert.match(f.find((x) => x.id === 'fatigue').detail, /frequency 2\.00 to 2\.50/)
  const cheap = flagsOf(rowOf({ ...cur, spend: 150 }, prev), win, fmt)  // reach no dearer, many ads: no flag
  assert.equal(cheap.some((x) => x.id === 'fatigue'), false)
})

test('spend without any result, a dearer purchase, and a better return are flagged', () => {
  const none = flagsOf(rowOf({ spend: 500, impressions: 9000, link_clicks: 90 }, { spend: 400, impressions: 9000, link_clicks: 90 }), win, fmt)
  assert.equal(none.find((x) => x.id === 'no-results').tone, 'bad')
  const dear = flagsOf(rowOf({ spend: 900, purchases: 3, atc: 5 }, { spend: 400, purchases: 4, atc: 6 }), win, fmt)
  assert.equal(dear.some((x) => x.id === 'cpa-up'), true)
  assert.equal(dear.some((x) => x.id === 'no-results'), false)
  const better = flagsOf(rowOf({ spend: 500, value: 2000, purchases: 3, atc: 3 }, { spend: 500, value: 1000, purchases: 3, atc: 3 }), win, fmt)
  assert.equal(better.find((x) => x.id === 'roas-up').tone, 'good')
  assert.equal(flagsOf(rowOf({ spend: 50 }, { spend: 40 }), win, fmt).length, 0)
})

test('one measure described: overall, trend, best and worst day, weekday pattern', () => {
  const dates = dayList('2026-12-01', '2026-12-28')  // four whole weeks, Tuesday 2026-12-01
  const days = {}
  dates.forEach((d, i) => { days[d] = { spend: 100, impressions: 1000, link_clicks: 10 + i, purchases: i % 7 === 5 ? 6 : 1 } })  // 6 on every Sunday
  const look = byDate(ad(days))
  const of = (ds) => rowOver([look], ds)
  const got = describeMetric(count('purchases'), of, dates)
  assert.equal(got.overall, 4 * 6 + 24 * 1)
  assert.deepEqual([got.best.v, got.worst.v], [6, 1])
  assert.equal(got.weekday.best.w, 6)  // Sunday
  assert.ok(got.weekday.ratio >= 1.3)
  const rising = describeMetric({ id: 'link_clicks', kind: 'count', value: (r) => r.link_clicks || 0 }, of, dates)
  assert.ok(rising.halves > 0.5)
  assert.equal(describeMetric(count('purchases'), of, dates.slice(0, 10)).weekday, null)  // under two weeks: no weekday claim
})

test('days with no spend are never the best or the worst day of a result', () => {
  const dates = dayList('2026-12-01', '2026-12-07')
  const look = byDate(ad({ '2026-12-01': { spend: 100, purchases: 2 }, '2026-12-02': { spend: 0, purchases: 0 }, '2026-12-03': { spend: 100, purchases: 5 } }))
  const got = describeMetric(count('purchases'), (ds) => rowOver([look], ds), dates)
  assert.deepEqual([got.best.date, got.worst.date], ['2026-12-03', '2026-12-01'])
})

test('which ad carries a total', () => {
  const a = { ad_id: '1' }
  const b = { ad_id: '2' }
  const items = [{ ad: a, lookup: byDate(ad({ '2026-12-01': { spend: 300, purchases: 1, impressions: 5000, link_clicks: 250 } })) },
    { ad: b, lookup: byDate(ad({ '2026-12-01': { spend: 100, purchases: 3, impressions: 5000, link_clicks: 50 } })) }]
  const dates = ['2026-12-01']
  const sales = contribution(count('purchases'), items, rowOver, dates)
  assert.deepEqual(sales.map((r) => [r.ad.ad_id, r.share, r.spendShare]), [['2', 0.75, 0.25], ['1', 0.25, 0.75]])
  const rates = contribution(ctr, items, rowOver, dates)
  assert.deepEqual(rates.map((r) => [r.ad.ad_id, r.v, r.share]), [['1', 0.05, null], ['2', 0.01, null]])  // a rate has no share
})

test('the timeline: quick ranges end today, custom ones are put the right way round, the page range is left to the page', () => {
  const today = '2026-12-22'
  assert.equal(resolveRange({ mode: 'page' }, today), null)
  assert.equal(resolveRange(undefined, today), null)
  assert.deepEqual(resolveRange({ mode: '7' }, today), { from: '2026-12-16', to: '2026-12-22' })
  assert.equal(spanDays('2026-12-16', '2026-12-22'), 7)
  assert.deepEqual(resolveRange({ mode: 'custom', from: '2026-12-10', to: '2026-12-01' }, today), { from: '2026-12-01', to: '2026-12-10' })  // typed backwards
  assert.deepEqual(resolveRange({ mode: 'custom', from: '2026-12-10', to: '2027-01-30' }, today), { from: '2026-12-10', to: today })  // not beyond today
  assert.deepEqual(resolveRange({ mode: 'custom', from: '2027-01-02', to: '2027-01-30' }, today), { from: today, to: today })  // wholly in the future
  assert.equal(resolveRange({ mode: 'custom', from: '2026-12-10', to: '' }, today), null)  // half typed
  const long = resolveRange({ mode: 'custom', from: '2020-01-01', to: today }, today)
  assert.equal(spanDays(long.from, long.to), MAX_DAYS)
  assert.equal(long.to, today)
})

test('stepping the timeline back and forward keeps its length and stops at today', () => {
  const today = '2026-12-22'
  const w = { from: '2026-12-16', to: '2026-12-22' }
  assert.deepEqual(shiftRange(w, -1, today), { from: '2026-12-09', to: '2026-12-15' })
  assert.deepEqual(shiftRange(shiftRange(w, -1, today), 1, today), w)
  assert.deepEqual(shiftRange({ from: '2026-12-01', to: '2026-12-10' }, 1, today), { from: '2026-12-11', to: '2026-12-20' })
  assert.deepEqual(shiftRange({ from: '2026-12-10', to: '2026-12-19' }, 1, today), { from: '2026-12-13', to: '2026-12-22' })  // would pass today: ends today
})

test('the zoom: a saved zoom finds its days, a stale one shows everything', () => {
  const ds = dayList('2026-12-01', '2026-12-10')
  assert.deepEqual(indexRange(ds, null), [0, 9])
  assert.deepEqual(indexRange(ds, { from: '2026-12-03', to: '2026-12-06' }), [2, 5])
  assert.deepEqual(indexRange(ds, { from: '2026-11-20', to: '2026-12-04' }), [0, 3])  // starts before the loaded days
  assert.deepEqual(indexRange(ds, { from: '2027-01-01', to: '2027-01-09' }), [0, 9])  // gone: show all
  assert.deepEqual(indexRange([], { from: 'a', to: 'b' }), [0, 0])
  assert.equal(zoomOf(ds, [0, 9]), null)
  assert.deepEqual(zoomOf(ds, [2, 5]), { from: '2026-12-03', to: '2026-12-06' })
})

test('dragging the zoom keeps at least three days and stays inside the period', () => {
  assert.deepEqual(dragRange('left', [2, 6], 1, 10), [3, 6])
  assert.deepEqual(dragRange('left', [2, 6], 9, 10), [4, 6])    // stops three days from the other handle
  assert.deepEqual(dragRange('left', [2, 6], -9, 10), [0, 6])
  assert.deepEqual(dragRange('right', [2, 6], -9, 10), [2, 4])
  assert.deepEqual(dragRange('right', [2, 6], 9, 10), [2, 9])
  assert.deepEqual(dragRange('move', [2, 4], 3, 10), [5, 7])
  assert.deepEqual(dragRange('move', [2, 4], 99, 10), [7, 9])   // the width is kept at the edge
  assert.deepEqual(dragRange('move', [2, 4], -99, 10), [0, 2])
  assert.deepEqual(dragRange('left', [0, 1], 1, 2), [0, 1])     // fewer than three days loaded: the window cannot shrink below what there is
  assert.deepEqual(centreOn(8, [0, 2], 10), [7, 9])
  assert.deepEqual(centreOn(5, [0, 2], 10), [4, 6])
})

test('the chart caption says up, down, steady, or that there is too little to say', () => {
  assert.equal(halvesText(null, 8), 'Too few events behind this to call a trend.')
  assert.equal(halvesText(0.01, 8), 'Steady across these 8 days.')
  assert.equal(halvesText(-0.384, 8), 'Down 38% in the second half of these 8 days.')
  assert.equal(halvesText(0.5, 14), 'Up 50% in the second half of these 14 days.')
})

test('the defaults: results from your own tracking, frequency instead of cost per visit for single ads, a saved choice always wins', () => {
  assert.equal(DEFAULT_MAIN, 'own_roas')
  assert.deepEqual(defaultExtras(false), ['cp_order', 'spend', 'ctr', 'cp_visit', 'cp_quiz'])
  assert.deepEqual(defaultExtras(true), ['cp_order', 'spend', 'ctr', 'frequency', 'cp_quiz'])
  assert.equal(1 + defaultExtras(false).length, 6)  // the main chart and five more; the board holds eight, so two places stay free to add to
  assert.equal(DEFAULT_TILES.length, 5)
  assert.deepEqual(extrasToShow(null, true), defaultExtras(true))
  assert.deepEqual(extrasToShow(undefined, false), defaultExtras(false))
  assert.deepEqual(extrasToShow(['spend'], true), ['spend'])
  assert.deepEqual(extrasToShow([], false), [])  // someone who removed every extra chart keeps none
})

test('the measure grid: empty means nothing to show, reach is not empty, search needs every word, moved measures rank by size', () => {
  const count = { kind: 'count' }
  const rate = { kind: 'rate' }
  assert.equal(isEmptyMeasure(count, 0), true)
  assert.equal(isEmptyMeasure(count, 12), false)
  assert.equal(isEmptyMeasure(rate, null), true)
  assert.equal(isEmptyMeasure(rate, 0), false)          // a rate of 0% is a real reading
  assert.equal(isEmptyMeasure({ kind: 'count', dailyOnly: true }, null), false)
  const m = { label: 'Cost per finished quiz', group: 'Costs', source: 'yours' }
  assert.equal(matchesFind(m, ''), true)
  assert.equal(matchesFind(m, 'quiz cost'), true)
  assert.equal(matchesFind(m, 'quiz meta'), false)
  assert.equal(matchesFind(m, 'YOURS'), true)
  const ch = (rel, ok = true) => ({ ok, rel })
  const items = [{ m: 'a', c: ch(0.05) }, { m: 'b', c: ch(-0.4) }, { m: 'c', c: ch(0.01) }, { m: 'd', c: null }, { m: 'e', c: ch(0.9, false) }, { m: 'f', c: ch(0.2) }]
  assert.deepEqual(rankByChange(items).map((x) => x.m), ['b', 'f', 'a'])
})

test('the analysis summary counts what needs a look and what moved for better or worse; ads are listed best first', () => {
  const flags = [{ tone: 'bad' }, { tone: 'warn' }, { tone: 'good' }]
  const moved = [{ tone: 'good' }, { tone: 'good' }, { tone: 'bad' }, { tone: '' }]
  assert.deepEqual(summaryOf(flags, moved), { look: 2, better: 2, worse: 1 })
  assert.deepEqual(summaryOf([], []), { look: 0, better: 0, worse: 0 })
  const rows = [{ id: 'a', v: 5, spend: 100 }, { id: 'b', v: null, spend: 900 }, { id: 'c', v: 9, spend: 50 }, { id: 'd', v: 5, spend: 300 }]
  assert.deepEqual(bestFirst({ lower: false }, rows).map((r) => r.id), ['c', 'd', 'a', 'b'])
  assert.deepEqual(bestFirst({ lower: true }, rows).map((r) => r.id), ['d', 'a', 'c', 'b'])
})
