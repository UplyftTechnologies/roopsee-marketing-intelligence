/** Everything the performance map can put on its axes. Fields come from /api/meta/map (mi/meta_map.py).
 *  kind: 'count' (log scale, its own row for none) · 'rate' (share, normal scale) · 'cost' (rupees per one, log scale, lower is better,
 *  its own row for ads with nothing to divide by) · 'ratio' (return on spend, normal scale). */
import { inr, num, pct } from '../../api'

export const money = (v) => (v == null ? '–' : v < 10 && v % 1 !== 0 ? `₹${v.toFixed(2)}` : inr(v))
const times = (v) => (v == null ? '–' : `${v.toFixed(2)}×`)
const share = (v) => (v == null ? '–' : pct(v, v < 0.1 ? 2 : 1))

const count = (id, label, group, source, one, extra = {}) => ({ id, label, group, source, one, kind: 'count', value: (a) => a[id] || 0, fmt: num, ...extra })
const rate = (id, label, source, top, bottom, base, extra = {}) => ({ id, label, group: 'Rates', source, kind: 'rate', top, bottom, base, value: (a) => (a[bottom] ? a[top] / a[bottom] : null), fmt: share, ...extra })
const cost = (id, label, source, bottom, per = 1, base = null) => ({ id, label, group: 'Costs', source, kind: 'cost', top: 'spend', bottom, per, base, lower: true, value: (a) => (a[bottom] ? (a.spend * per) / a[bottom] : null), fmt: money })

export const METRICS = [
  count('lpv', 'Landing page views', 'Web visits', 'Meta', 'landing page view'),
  count('visits', 'Your visits', 'Web visits', 'yours', 'visit'),
  count('engaged', 'Your engaged visits', 'Web visits', 'yours', 'engaged visit'),
  count('quiz_started', 'Quiz started', 'Quiz', 'yours', 'quiz start'),
  count('quiz_done', 'Quiz finished', 'Quiz', 'yours', 'finished quiz'),
  count('content_views', 'Product content views', 'Funnel (Meta)', 'Meta', 'content view'),
  count('atc', 'Meta add-to-carts', 'Funnel (Meta)', 'Meta', 'add-to-cart'),
  count('checkouts', 'Initiate checkout', 'Funnel (Meta)', 'Meta', 'checkout'),
  count('registrations', 'Registrations', 'Funnel (Meta)', 'Meta', 'registration'),
  count('purchases', 'Meta purchases', 'Funnel (Meta)', 'Meta', 'purchase', { returns: 'value' }),
  count('value', 'Meta purchase value', 'Funnel (Meta)', 'Meta', null, { fmt: money, returns: 'value' }),
  count('product', 'Your product-view visits', 'Funnel (your site)', 'yours', 'product-view visit'),
  count('carts', 'Your cart visits', 'Funnel (your site)', 'yours', 'cart visit', { returns: 'revenue' }),
  count('checkout_visits', 'Your checkout visits', 'Funnel (your site)', 'yours', 'checkout visit', { returns: 'revenue' }),
  count('orders', 'Your orders', 'Funnel (your site)', 'yours', 'order', { returns: 'revenue' }),
  count('revenue', 'Your revenue', 'Funnel (your site)', 'yours', null, { fmt: money, returns: 'revenue' }),
  count('impressions', 'Impressions', 'Clicks and reach', 'Meta', 'impression'),
  count('link_clicks', 'Link clicks', 'Clicks and reach', 'Meta', 'link click'),
  count('clicks', 'All clicks', 'Clicks and reach', 'Meta', 'click'),
  count('video_views', 'Video views', 'Engagement', 'Meta', 'video view'),
  count('engagement', 'Post engagement', 'Engagement', 'Meta', 'engagement'),
  count('reactions', 'Reactions', 'Engagement', 'Meta', 'reaction'),
  count('saves', 'Saves', 'Engagement', 'Meta', 'save'),
  count('comments', 'Comments', 'Engagement', 'Meta', 'comment'),
  count('messages', 'Message conversations', 'Engagement', 'Meta', 'conversation'),
  count('wishlist', 'Wishlist adds', 'Engagement', 'Meta', 'wishlist add'),
  rate('ctr', 'Click rate', 'Meta', 'link_clicks', 'impressions', 'impressions'),
  rate('lpv_rate', 'Landing page view rate', 'Meta', 'lpv', 'link_clicks', 'link_clicks'),
  rate('cart_rate', 'Cart rate', 'yours', 'carts', 'visits', 'visits'),
  rate('checkout_rate', 'Checkout rate', 'yours', 'checkout_visits', 'visits', 'visits'),
  rate('quiz_start_rate', 'Quiz start rate', 'yours', 'quiz_started', 'visits', 'visits'),
  rate('quiz_finish_rate', 'Quiz completion rate', 'yours', 'quiz_done', 'quiz_started', 'quiz_started'),
  rate('bounce_rate', 'Bounce rate', 'yours', 'bounced', 'visits', 'visits', { lower: true }),
  rate('roas', 'Return on spend (Meta)', 'Meta', 'value', 'spend', 'impressions', { kind: 'ratio', fmt: times }),
  rate('own_roas', 'Return on spend (yours)', 'yours', 'revenue', 'spend', 'impressions', { kind: 'ratio', fmt: times }),
  cost('cpc', 'Cost per link click', 'Meta', 'link_clicks', 1, 'impressions'),
  cost('cpm', 'Cost per 1,000 impressions', 'Meta', 'impressions', 1000, 'impressions'),
  cost('cp_lpv', 'Cost per landing page view', 'Meta', 'lpv'),
  cost('cp_visit', 'Cost per visit', 'yours', 'visits'),
  cost('cp_quiz', 'Cost per finished quiz', 'yours', 'quiz_done'),
  cost('cp_order', 'Cost per order', 'yours', 'orders'),
  cost('cp_atc', 'Cost per add-to-cart', 'Meta', 'atc'),
  cost('cp_checkout', 'Cost per checkout', 'Meta', 'checkouts'),
  cost('cp_purchase', 'Cost per purchase', 'Meta', 'purchases'),
]
export const METRIC = Object.fromEntries(METRICS.map((m) => [m.id, m]))
export const QUICK = [['purchases', 'Purchases'], ['atc', 'Add-to-carts'], ['checkouts', 'Checkout'], ['lpv', 'Landing page views'], ['quiz_done', 'Quiz finished']]
export const GROUPS = [...new Set(METRICS.map((m) => m.group))]
export const sourceName = (m) => (m.source === 'Meta' ? 'Meta' : 'your tracking')

/** What a measure is, in a sentence. */
const PARTS = { bounced: 'visits that left at once' }
export const explain = (m) => {
  const name = (k) => PARTS[k] || (k === 'spend' ? 'spend' : METRIC[k].label.replace(/^./, (c) => c.toLowerCase()).replace(/^meta /, 'Meta '))
  const who = m.source === 'Meta' ? 'Meta’s own count, within its attribution window, so it can differ from what your site saw.' : 'From your tracking, on visits tied to the ad; visits whose link did not identify the ad are not counted.'
  const sum = m.kind === 'count' ? '' : m.kind === 'cost' ? `Spend ÷ ${name(m.bottom)}${m.per ? ` × ${num(m.per)}` : ''}, lower is better. ` : `${name(m.top).replace(/^./, (c) => c.toUpperCase())} ÷ ${name(m.bottom)}, ${m.lower ? 'lower' : 'higher'} is better. `
  return sum + who
}

/** The smallest sample a rate (or a cost per click / impression) needs before an ad is drawn. */
export const BASES = { impressions: ['impressions', 500], link_clicks: ['link clicks', 30], visits: ['visits', 30], quiz_started: ['quiz starts', 10] }

export const X_AXES = [
  { id: 'spend', label: 'Spend', fmt: money, tick: (v) => (v >= 100000 ? `₹${v / 100000}L` : v >= 1000 ? `₹${v / 1000}k` : `₹${v}`) },
  ...['impressions', 'link_clicks', 'lpv', 'visits'].map((id) => ({ id, label: METRIC[id].label, fmt: num, tick: (v) => (v >= 100000 ? `${v / 100000}L` : v >= 1000 ? `${v / 1000}k` : `${v}`) })),
]

const sum = (list, k) => list.reduce((n, a) => n + (a[k] || 0), 0)
/** The measure over a whole set of ads: counts add up; rates and costs are worked out from the totals, never averaged. */
export const overall = (m, ads) => {
  if (m.kind === 'count') return sum(ads, m.id)
  const bottom = sum(ads, m.bottom)
  return bottom ? (sum(ads, m.top) * (m.per || 1)) / bottom : null
}
export const total = sum

/** The ad that does best: the most (or, for costs and bounce rate, the least). Among equals: counts prefer the one that spent less, others the one that spent more. */
export const ranked = (m, ads) => [...ads].sort((a, b) => {
  const x = m.value(a)
  const y = m.value(b)
  if (x == null || y == null) return (x == null) - (y == null) || b.spend - a.spend
  return (m.lower ? x - y : y - x) || (m.kind === 'count' ? a.spend - b.spend : b.spend - a.spend)
})
export const bestOf = (m, ads) => {
  const first = ranked(m, ads)[0]
  const v = first ? m.value(first) : null
  return v == null || (v === 0 && !m.lower) ? '' : first.ad_id
}
