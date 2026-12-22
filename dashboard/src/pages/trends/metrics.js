/** The measures on the Ad trends tab: the performance map's measures (pages/map/metrics.js), plus spend, reach and frequency, which the map has
 *  no use for as axes. Each works on a row of summed counts, whether that row is one day of one ad, a week, or several ads together. */
import { num } from '../../api'
import { GROUPS as MAP_GROUPS, METRICS as MAP_METRICS, explain, money } from '../map/metrics'

const AUDIENCE = 'Spend and audience'

const extra = [
  { id: 'spend', label: 'Spend', group: AUDIENCE, source: 'Meta', kind: 'count', value: (a) => a.spend || 0, fmt: money },
  // people overlap between ads and between days, so reach cannot be added up: it is read for one ad, one day at a time
  { id: 'reach', label: 'Reach', group: AUDIENCE, source: 'Meta', kind: 'count', one: 'person', single: true, dailyOnly: true, value: (a) => a.reach || 0, fmt: num },
  { id: 'frequency', label: 'Frequency', group: AUDIENCE, source: 'Meta', kind: 'rate', top: 'impressions', bottom: 'reach', lower: true, single: true,
    value: (a) => (a.reach ? a.impressions / a.reach : null), fmt: (v) => (v == null ? '–' : v.toFixed(2)) },
]

export const TREND_METRICS = [...extra, ...MAP_METRICS]
export const TREND_METRIC = Object.fromEntries(TREND_METRICS.map((m) => [m.id, m]))
export const TREND_GROUPS = [AUDIENCE, ...MAP_GROUPS]

/** The measures offered as one-click tabs above the main chart. */
export const QUICK_TREND = [['own_roas', 'Return on spend (yours)'], ['cp_order', 'Cost per order'], ['orders', 'Your orders'], ['spend', 'Spend'], ['ctr', 'Click rate'], ['purchases', 'Meta purchases']]

/** What a measure is, in a sentence. */
export function explainTrend(m) {
  if (m.id === 'spend') return 'The money Meta says each ad spent, day by day.'
  if (m.id === 'reach') return 'Different people who saw the ad that day, by Meta. Shown for one ad, by day: the same person sees several ads and comes back on other days, so reach cannot be added up.'
  if (m.id === 'frequency') return 'Impressions ÷ reach: how many times each person saw the ad, lower is better. For a week it is impressions ÷ the sum of each day’s reach, the average on the days people saw the ad. Rising frequency with a falling click rate is the usual sign of a tired ad. Shown for one ad.'
  return explain(m)
}

/** Whether a measure can be read: reach and frequency need exactly one ad (or each ad drawn on its own), and reach only by day. */
export const available = (m, adCount, compare, grain = 'day') => (!m.single || adCount === 1 || compare) && (!m.dailyOnly || grain === 'day')
