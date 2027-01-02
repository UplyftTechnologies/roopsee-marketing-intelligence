/** What the Users filters are, how they read as tags, and how a label shown on a person turns into a filter. Server side: mi/user_filters.py */
import { day, num } from '../api'

// switches: [id, name, hint]. DID reads "Did / Did not", IS reads "Is / Is not".
export const DID = [
  ['product', 'Viewed a product'], ['cart', 'Added to cart'], ['checkout', 'Reached checkout'], ['pay', 'Started payment'], ['order', 'Ordered'],
  ['quiz_start', 'Started the quiz'], ['quiz_done', 'Quiz users', 'Finished the skin quiz'], ['search', 'Searched'],
  ['roop', 'Opened Roop', 'Opened the skin-care assistant'], ['roop_asked', 'Asked Roop a question', 'Sent at least one message to the assistant'],
  ['blog', 'Read a blog', 'Opened a blog article'], ['blog_done', 'Finished a blog', 'Scrolled to the end of a blog article'],
  ['oos', 'Saw an out-of-stock product', 'Opened the page of a product that was out of stock'],
]
export const REVISITS = [
  ['returning', 'Returning visitor', 'Visited again on a later day'], ['after_delivery', 'Came back after delivery', 'A new visit after one of their orders was delivered (only orders with a recorded delivery time)'],
  ['tracking', 'Tracked an order', 'Opened order tracking, order history or the courier tracking button'], ['tracking_link', 'Opened a tracking link', 'Had a visit that started on a /tracking/… page'],
]
export const CONTACT = [['phone', 'Reachable by phone'], ['pincode', 'Chose a delivery pincode'], ['address', 'Saved an address']]
export const INTERESTS = [
  ['label:app_user', 'App users', 'Used the Android app'], ['label:makeup_user', 'Makeup users'], ['label:skincare_user', 'Skincare users'], ['label:hair_body_user', 'Hair & body users'],
  ['label:price_budget', 'Budget shoppers'], ['label:price_mid', 'Mid-range shoppers'], ['label:price_premium', 'Premium shoppers'], ['label:discount_checker', 'Discount checkers', 'Opened coupons, offers or the wallet'],
  ['label:coupon_user', 'Coupon users', 'Placed an order with a coupon'], ['label:searcher', 'Searchers', 'Searched three or more times'], ['label:filterer', 'Filter & sort users'], ['label:no_results', 'Hit a search with no results'],
]
const IS = new Set([...CONTACT, ...INTERESTS].map(([id]) => id))
const SWITCH = Object.fromEntries([...DID, ...REVISITS, ...CONTACT, ...INTERESTS].map(([id, name]) => [id, name]))

export const LISTS = {
  segment: 'Journey stage', account: 'Account', concern: 'Skin concern', age: 'Age', gender: 'Gender', skin: 'Skin type',
  channel: 'First seen via', campaign: 'First campaign', placement: 'Ad placement', state: 'State', city: 'City', device: 'Device',
  lastseen: 'Last seen', visits: 'Visit pattern', cameback: 'Came back after', quiz: 'Skin quiz', interest: 'Interest', price: 'Price range', behaviour: 'Behaviour',
}
export const RANGES = [['sessions', 'Visits'], ['carts', 'Visits with a cart'], ['checkouts', 'Visits with checkout'], ['orders', 'Orders'], ['revenue', 'Revenue (₹)']]
export const DATES = [['first_seen', 'First seen between'], ['last_seen', 'Last seen between']]
const FIXED = { registered: 'Registered', anonymous: 'Anonymous', week: 'in the last 7 days', month: '8 to 30 days ago', older: 'over 30 days ago', once: 'visited once', returned: 'came back' }
export const VIEW_KEYS = ['has', 'lacks', 'match', 'segment', 'account', 'lastseen']

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some((x) => x !== '' && x != null))
/** The filters with one set (or removed when empty). */
export const put = (filters, key, v) => {
  const { [key]: _, ...rest } = filters
  const next = empty(v) ? rest : { ...rest, [key]: v }
  if (!next.has || next.has.length < 2) delete next.match
  return next
}
export const stateOf = (f, id) => (f.has?.includes(id) ? 'did' : f.lacks?.includes(id) ? 'not' : 'any')
export const setSwitch = (f, id, state) => {
  const has = (f.has || []).filter((x) => x !== id)
  const lacks = (f.lacks || []).filter((x) => x !== id)
  return put(put(f, 'has', state === 'did' ? [...has, id] : has), 'lacks', state === 'not' ? [...lacks, id] : lacks)
}

const span = (v, ends, show) => {
  const [a, b] = ends.map((e) => v?.[e])
  const set = (x) => x != null && x !== ''
  return set(a) && set(b) ? `${show(a)} to ${show(b)}` : set(a) ? `from ${show(a)}` : `up to ${show(b)}`
}
/** Every active filter as a removable tag: { key, text, off(filters) }. */
export function tagsOf(f, facets) {
  const title = (key, v) => facets?.[key]?.find((o) => o.value === v)?.label || FIXED[v] || String(v).replace(/^concern:/, '')
  return [
    ...(f.has || []).map((id) => ({ key: `d:${id}`, text: `${IS.has(id) ? 'Is' : 'Did'}: ${SWITCH[id] || id}`, off: (x) => setSwitch(x, id, 'any') })),
    ...(f.lacks || []).map((id) => ({ key: `n:${id}`, text: `${IS.has(id) ? 'Is not' : 'Did not'}: ${SWITCH[id] || id}`, off: (x) => setSwitch(x, id, 'any') })),
    ...Object.entries(LISTS).flatMap(([key, name]) => (f[key] || []).map((v) => ({ key: `${key}:${v}`, text: `${name}: ${title(key, v)}`, off: (x) => put(x, key, (x[key] || []).filter((y) => y !== v)) }))),
    ...RANGES.filter(([k]) => f[k]).map(([k, name]) => ({ key: k, text: `${name}: ${span(f[k], ['min', 'max'], (x) => num(Number(x)))}`, off: (x) => put(x, k, null) })),
    ...DATES.filter(([k]) => f[k]).map(([k, name]) => ({ key: k, text: `${name}: ${span(f[k], ['from', 'to'], (x) => day(x))}`, off: (x) => put(x, k, null) })),
    ...(f.pincode ? [{ key: 'pincode', text: `Pincode: ${f.pincode}…`, off: (x) => put(x, 'pincode', null) }] : []),
    ...(f.event ? [{ key: 'event', text: `Had event: ${f.event}`, off: (x) => put(x, 'event', null) }] : []),
  ]
}

const sameList = (a = [], b = []) => a.length === b.length && a.every((x) => b.includes(x))
/** Is this quick view what the filters say right now? */
export const isView = (f, set) => VIEW_KEYS.every((k) => (k === 'match' ? (f.match || 'all') === (set.match || 'all') : sameList(f[k], set[k])))
export const applyView = (f, set) => ({ ...Object.fromEntries(Object.entries(f).filter(([k]) => !VIEW_KEYS.includes(k))), ...set })

/* ---------- from a label on screen to a filter ---------- */
export const labelFilter = (key) => (key.startsWith('concern:') ? { concern: [key] } : key === 'quiz_taker' ? { has: ['quiz_done'] }
  : key === 'quiz_dropped' ? { has: ['quiz_start'], lacks: ['quiz_done'] } : { has: [`label:${key}`] })
/** Add a clicked label to the filters already there: switches are added, a list is replaced by the clicked value. */
export const addFilter = (f, patch) => {
  let next = f
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'has' || k === 'lacks') v.forEach((id) => { next = setSwitch(next, id, k === 'has' ? 'did' : 'not') })
    else next = put(next, k, v)
  }
  return next
}

/** Filters saved by an earlier version of this page (or in an older shared link), in today's form. */
export function upgrade(filters, preset, segment) {
  let f = { ...(filters || {}) }
  const quiz = f.quiz
  if (quiz?.length === 1) {
    delete f.quiz
    f = addFilter(f, quiz[0] === 'completed' ? { has: ['quiz_done'] } : quiz[0] === 'unfinished' ? { has: ['quiz_start'], lacks: ['quiz_done'] } : { lacks: ['quiz_start'] })
  }
  const old = { cart_abandoners: { has: ['cart'], lacks: ['order'] }, checkout_abandoners: { has: ['checkout'], lacks: ['order'] }, logged_in: { account: ['registered'] },
    buyers: { has: ['order'] }, reachable: { has: ['phone'] }, has_pincode: { has: ['pincode'] }, saved_address: { has: ['address'] } }[preset]
  if (old) f = addFilter(f, old)
  if (segment) f.segment = [segment]
  return f
}
