import { createContext, useContext, useEffect, useState } from 'react'

// What each report last answered, so coming back to a page shows it at once while it is asked again (kept until the page is reloaded).
const seen = new Map()
const KEEP = 60
const remember = (key, data) => {
  seen.delete(key)
  seen.set(key, data)
  if (seen.size > KEEP) seen.delete(seen.keys().next().value)
}
const READ_ONLY = ['/journey-presets/match', '/prices/sync']  // POSTs after which what is on screen is still right

export async function api(path, { method = 'GET', params, body, signal } = {}) {
  if (method !== 'GET' && !READ_ONLY.includes(path)) seen.clear()  // something is being edited: old answers may be wrong
  const qs = new URLSearchParams()
  Object.entries(params || {}).forEach(([k, v]) => {
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, x))  // repeated parameter (e.g. several payload filters)
    else if (v !== undefined && v !== null && v !== '') qs.set(k, v)
  })
  const res = await fetch(`/api${path}${qs.toString() ? `?${qs}` : ''}`, {
    method,
    signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = (await res.json()).detail || msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

/** useState that survives leaving the page and coming back (kept per browser tab in sessionStorage). `fresh` = ignore what was stored. */
export function usePersisted(key, initial, fresh = false) {
  const [v, setV] = useState(() => {
    if (!fresh) { try { const s = sessionStorage.getItem(`mi:${key}`); if (s != null) return JSON.parse(s) } catch { /* ignore */ } }
    return initial
  })
  useEffect(() => { try { sessionStorage.setItem(`mi:${key}`, JSON.stringify(v)) } catch { /* ignore */ } }, [key, v])
  return [v, setV]
}

/** Share links: the page's date range and filters, packed into the link after the # (base64url of JSON, so it has no characters that need escaping). */
export const encodeShare = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj))
  let bin = ''
  bytes.forEach((b) => { bin += String.fromCharCode(b) })
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const decodeShare = (s) => {
  if (!s) return null
  try {
    const b = s.replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4))
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))))
  } catch { return null }
}
export const DEVICE_OPTIONS = [
  ['', 'All devices'], ['Mobile web,Desktop web,Tablet web', 'All web'], ['Mobile web', 'Mobile web'], ['Desktop web', 'Desktop web'], ['Tablet web', 'Tablet web'], ['App', 'Android app'],
]
export const SALES_OPTIONS = [['', 'All sales'], ['paid_or_cod', 'Paid or cash on delivery'], ['confirmed', 'Confirmed payments only']]
export const shareLink = (tab, state) => `${location.origin}${location.pathname}#${tab}?s=${encodeShare(state)}`

/** Global filters shared by every tab. `tick` bumps after a refresh/exclusion apply so views reload. */
export const FilterCtx = createContext(null)
export const useFilters = () => useContext(FilterCtx)

/** Fetch with the global date range + include-excluded flag applied (pass `scoped: false` to skip). */
export function useApi(path, extra = {}, { scoped = true } = {}) {
  const f = useFilters()
  const [attempt, setAttempt] = useState(0)
  const dev = scoped && f.deviceApplies ? f.deviceType || '' : ''
  const sales = scoped && f.salesApplies ? f.salesBasis || '' : ''
  const key = JSON.stringify([path, extra, scoped ? [f.from, f.to, f.includeExcluded, dev, sales] : null, f.tick])
  const [state, setState] = useState(() => ({ data: seen.get(key) ?? null, loading: true, error: null }))
  useEffect(() => {
    const stop = new AbortController()  // a request nobody waits for any more is dropped, freeing the browser's connection
    const last = seen.get(key)
    setState((s) => ({ data: last ?? s.data, loading: true, error: null }))
    const params = scoped
      ? { date_from: f.from, date_to: f.to, include_excluded: f.includeExcluded, device_type: dev || undefined, sales: sales || undefined, ...extra }
      : extra
    api(path, { params, signal: stop.signal })
      .then((data) => {
        if (stop.signal.aborted) return
        remember(key, data)
        setState({ data, loading: false, error: null })
      })
      .catch((error) => { if (!stop.signal.aborted) setState({ data: null, loading: false, error: error.message }) })
    return () => stop.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  return { ...state, retry: () => setAttempt((n) => n + 1) }
}

/** Keep a list's page for the same filters so returning from a detail can restore the same rows. */
export function usePageOffset(key, filters) {
  const scope = JSON.stringify(filters)
  const [last, setLast] = usePersisted(`${key}.page`, null)
  const offset = last?.scope === scope ? last.offset : 0
  return [offset, (next) => setLast({ scope, offset: next })]
}

const nf = new Intl.NumberFormat('en-IN')
export const num = (v) => (v === null || v === undefined ? '–' : nf.format(Math.round(v)))
export const inr = (v) => (v === null || v === undefined ? '–' : '₹' + nf.format(Math.round(v)))
export const pct = (v, d = 1) => (v === null || v === undefined ? '–' : (v * 100).toFixed(d) + '%')
export const dt = (v) => {
  if (!v) return '–'
  const d = new Date(v)
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })
}
export const tod = (v) => (v ? new Date(v).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }) : '–')
export const day = (v) => (v ? new Date(v + (String(v).length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '–')
export const dur = (s) => {
  if (!s && s !== 0) return '–'
  if (s < 60) return `${Math.round(s)}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
  if (s < 86400) return `${(s / 3600).toFixed(1)}h`
  return `${(s / 86400).toFixed(1)}d`
}
export const KEY_LABEL = {
  product_view: 'Product view', add_to_cart: 'Add to cart', view_cart: 'View cart', checkout_view: 'Checkout',
  address: 'Address', pay_started: 'Pay started', order_placed: 'Order placed', quiz_started: 'Quiz started',
  quiz_completed: 'Quiz done', login: 'Login', search: 'Search', wishlist: 'Wishlist', assistant: 'Assistant', app_open: 'App open',
  address_saved: 'Address saved', payment_failed: 'Payment failed', login_prompt: 'Login prompt',
  roop_chat: '💬 Roop chat', checked_delivery_pincode: 'Checked Pincode', clicked_address_modal_open: 'Address Opened',
}
