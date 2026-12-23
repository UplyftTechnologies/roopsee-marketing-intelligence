import { createContext, useContext, useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import { dt, inr } from '../../api'

export const SITES = [['nykaa', 'Nykaa'], ['tira', 'Tira'], ['purplle', 'Purplle'], ['myntra', 'Myntra']]
export const COLOR = { nykaa: 'var(--series-1)', tira: 'var(--series-2)', purplle: 'var(--series-3)', myntra: 'var(--series-4)' }
export const siteName = (k) => SITES.find(([x]) => x === k)?.[1] || k
export const STATE_TEXT = { priced: 'Priced', review: 'To review', not_available: 'Not available', unchecked: 'Not checked' }

export const gapText = (g) => (g == null ? '–' : `${g > 0 ? '+' : ''}${(g * 100).toFixed(1)}%`)
export const gapTone = (g) => (g == null ? '' : g > 0.01 ? 'bad' : g < -0.01 ? 'good' : '')
/** Our price against another, in rupees and words. */
export const diffText = (ours, theirs) => {
  if (ours == null || theirs == null) return ''
  const d = Math.round(ours - theirs)
  return d > 0 ? `${inr(d)} more` : d < 0 ? `${inr(-d)} less` : 'same price'
}
export const age = (t) => {
  if (!t) return ''
  const h = (Date.now() - new Date(t).getTime()) / 36e5
  return h < 1 ? 'just now' : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`
}
export const thumb = (img) => String(img || '').split(/[,\s]+/).find((x) => x.startsWith('http')) || null

/* ---------- price colours: one rule for every screen, across Roopsee and the shops ---------- */
const NEAR = 0.05  // "near the cheapest": at most this much above it
const priced = (all) => all.filter((x) => x > 0)
/** 'green' cheapest · 'yellow' near the cheapest · 'red' dearer · '' when there is nothing to compare with. */
export const priceTone = (price, all) => {
  const p = priced(all)
  if (!(price > 0) || p.length < 2) return ''
  const low = Math.min(...p)
  return price <= low + 0.005 ? 'green' : price <= low * (1 + NEAR) + 0.005 ? 'yellow' : 'red'
}
export const toneClass = (price, all) => { const t = priceTone(price, all); return t ? ` tone-${t}` : '' }
export const toneText = (price, all) => {
  const t = priceTone(price, all)
  if (!t) return ''
  const low = Math.min(...priced(all))
  return t === 'green' ? 'Cheapest of all' : `${(((price - low) / low) * 100).toFixed(1)}% above the cheapest`
}
/** The prices of one product side by side: ours, then each shop's. */
export const rowPrices = (row) => [row.our_price, ...SITES.map(([k]) => (row.sites[k]?.state === 'priced' ? row.sites[k].price : null))]
export function ToneLegend() {
  return (
    <span className="pi-legend">
      {[['green', 'Cheapest'], ['yellow', `Near: up to ${NEAR * 100}% above`], ['red', 'Expensive']].map(([t, text]) => <span key={t}><i className={`pi-swatch tone-${t}`} aria-hidden="true" />{text}</span>)}
    </span>
  )
}

/* ---------- Roopsee offers: what a customer pays for one unit after the ticked offers, in the discount simulator's order ---------- */
// cart coupon (the best of the ticked ones) → delivery and platform fees → pay online → app. Keep in step with mi/products.py checkout_price().
export const OFFERS = [['new15', 'New 15'], ['glo10', 'GLO10'], ['flat150', 'FLAT150'], ['flat300', 'FLAT300'], ['flat500', 'FLAT500'], ['fees', 'Delivery + platform fees'], ['online', 'Online Discount'], ['app', 'App Discount']]
export const DEFAULT_OFFERS = { new15: true }  // only NEW15 is ticked to begin with; the online and app discounts, the returning-customer coupons and the fees are opt-in
/** The ticked offers as the `offers` value the server takes, e.g. 'new15,app'. */
export const offersParam = (sel) => OFFERS.filter(([k]) => sel?.[k]).map(([k]) => k).join(',') || 'none'
const cut = (paise, percent) => Math.floor((paise * percent + 5000) / 10000) * 100  // a discount rounded half-up to a whole rupee
const couponOf = (key, rules) => rules?.coupons?.find((c) => c.code.toLowerCase() === key)
/** Whether an offer can apply to this regular price: a coupon needs its cart range, the app discount its minimum. */
export const offerApplies = (price, key, rules) => {
  if (!rules || price == null) return !!rules
  const c = couponOf(key, rules)
  if (c) return price >= c.minimum && (c.maximum == null || price < c.maximum)
  return key !== 'app' || price >= rules.app_minimum
}
/** Our regular price after the ticked offers. */
export const offerPrice = (price, sel, rules) => {
  if (price == null || !rules) return price
  const selling = Math.round(price * 100)
  let coupon = null, off = 0
  for (const c of rules.coupons) {
    const key = c.code.toLowerCase()
    if (!sel?.[key] || !offerApplies(price, key, rules)) continue
    const amount = Math.min(c.flat != null ? c.flat * 100 : cut(selling, c.percent), selling)
    if (amount > off) { coupon = c.code; off = amount }
  }
  const after = selling - off
  const fees = sel?.fees && after < rules.fees.below * 100 && coupon !== 'GLO10' ? (rules.fees.delivery + rules.fees.platform) * 100 : 0
  const online = sel?.online ? cut(after + fees, rules.online_percent) : 0
  const app = sel?.app && offerApplies(price, 'app', rules) ? cut(after + fees - online, rules.app_percent) : 0
  return (after + fees - online - app) / 100
}
/** The row as if Roopsee charged (the pop-up uses this to change the ticked discounts for one product) the discounted price: gap, cheapest, position and discount are worked out again against it. */
export const withOffers = (row, sel, rules) => {
  if (!rules) return row
  const ours = offerPrice(row.regular_price ?? row.our_price, sel, rules)  // the server's our_price already has the page's discounts: start from the regular price
  const gap = (theirs) => (ours && theirs ? Math.round((ours / theirs - 1) * 1e4) / 1e4 : null)
  const sites = Object.fromEntries(Object.entries(row.sites).map(([k, v]) => [k, v.price ? { ...v, gap: gap(v.price) } : v]))
  const g = gap(row.cheapest_price)
  return { ...row, our_price: ours, regular_price: row.regular_price ?? row.our_price, our_discount: row.our_mrp ? Math.round((1 - ours / row.our_mrp) * 1e4) / 1e4 : row.our_discount, sites, gap: g,
    position: g == null ? 'no_data' : g > 0.01 ? 'dearer' : g < -0.01 ? 'cheaper' : 'same', saving_needed: g > 0 ? Math.round((ours - row.cheapest_price) * 100) / 100 : 0 }
}
/** Check boxes for the discounts; a box that cannot apply to the product (or to any, when `price` is null) is shown unavailable. */
export function OfferChecks({ value, onChange, rules, price, label = 'Roopsee price after' }) {
  if (!rules) return null
  return (
    <div className="pi-offers" role="group" aria-label={label}>
      <span className="pi-sub">{label}</span>
      {OFFERS.map(([k, text]) => {
        const ok = price == null || offerApplies(price, k, rules)
        return (
          <label key={k} className="pi-toggle" title={ok ? undefined : 'Not available at this price'}>
            <input type="checkbox" checked={!!value[k] && ok} disabled={!ok} onChange={(e) => onChange({ ...value, [k]: e.target.checked })} /> {text}
          </label>
        )
      })}
    </div>
  )
}

/* ---------- doubtful readings: shown for a person to check, never changed or left out of the numbers ---------- */
const BIG_GAP = 0.35
const BUNDLE = /\b(combo|pack of \d+|set of \d+|duo|kit|twin pack|multipack)\b/i
const spaced = (s) => String(s || '').replace(/[-_/]+/g, ' ')
/** A shop page that sells several items while our product is a single one. */
export const looksBundled = (ourName, theirText) => BUNDLE.test(spaced(theirText)) && !BUNDLE.test(spaced(ourName))
/** Why a priced shop cell deserves a look, or null. */
export const doubt = (row, v) => {
  if (v?.state !== 'priced') return null
  if (v.price <= 1 || row.our_price >= 10 * v.price) return 'Unusually low price'
  if (looksBundled(row.name, v.url)) return 'The page looks like a combo or multi-pack'
  if (v.gap != null && Math.abs(v.gap) > BIG_GAP) return `Gap over ${BIG_GAP * 100}%: check the product and size`
  return null
}
export const rowDoubtful = (row) => SITES.some(([k]) => doubt(row, row.sites[k]))

/** A readable title from a product page address, for suggestions that were never opened. */
export const slugName = (url) => {
  const path = String(url || '').replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '')
  const m = path.match(/^\/([^/]+)\/p\/\d+/) || path.match(/\/product\/([^/]+)/)
  const slug = (m ? m[1] : path).replace(/-\d{5,}$/, '').replace(/-percentage\b/g, '%')
  return slug.split(/[-/]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || url
}

export function useNarrow(query = '(max-width: 700px)') {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mm = window.matchMedia(query)
    const change = () => setMatch(mm.matches)
    change()
    mm.addEventListener('change', change)
    return () => mm.removeEventListener('change', change)
  }, [query])
  return match
}

export function Thumb({ image, size = 40 }) {
  const [broken, setBroken] = useState(false)
  const src = thumb(image)
  return (
    <span className="pi-thumb" style={{ width: size, height: size }}>
      {src && !broken ? <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} /> : <Icon name="image" size={size * 0.45} />}
    </span>
  )
}

/* ---------- refreshing one product ---------- */
/** A context, so buttons and cells stay current inside table rows that are not redrawn. */
export const OneCtx = createContext(null)

const OUTCOME = {
  priced: (r) => `price read ${inr(r.price)}`, review: () => 'needs review', not_found: () => 'not found', no_price: () => 'no price on the page',
  failed: (r) => `failed: ${r.detail}`, stopped: () => 'stopped', unchecked: () => 'not checked',
}
/** What a finished one-product run did on each shop. */
export const outcomeLines = (job) => SITES.filter(([k]) => job.sites?.[k]?.result).map(([k, label]) => {
  const r = job.sites[k].result
  return { site: k, label, text: OUTCOME[r.state]?.(r) || r.state, bad: r.state === 'failed' }
})

/** This product's part of the current one-product run: whether it is starting or running, and each shop's progress or result. */
export function useProductRun(productId) {
  const one = useContext(OneCtx)
  const mine = one.job?.product?.product_id === productId
  return {
    busy: one.starting === productId || (mine && one.job.running),
    running: mine && one.job.running,
    sites: mine ? one.job.sites : null,
    disabled: one.disabled,
    refresh: () => one.refresh(productId),
  }
}

/** The refresh button of one product: an icon in lists, with a label where there is room. */
export function RefreshButton({ productId, name, label }) {
  const run = useProductRun(productId)
  const text = run.busy ? 'Refreshing…' : 'Refresh'
  return (
    <button type="button" className={`${label ? 'btn small' : 'pi-iconbtn'} pi-refresh no-copy${run.busy ? ' busy' : ''}`} disabled={run.disabled}
      onClick={(e) => { e.stopPropagation(); run.refresh() }} onKeyDown={(e) => e.stopPropagation()}
      aria-label={label ? undefined : `${text} prices of ${name}`} title="Read this product's price on each shop now">
      <Icon name="refresh" size={label ? 14 : 16} />{label ? <span>{text}</span> : null}
    </button>
  )
}

/** One shop's price of one product: the price (a link to the page) and one line of detail. */
export function ShopPrice({ row, site, onReview }) {
  const v = row.sites[site]
  const run = useProductRun(row.product_id)
  const progress = run.sites?.[site]
  const result = progress?.result
  const stop = (e) => e.stopPropagation()
  const review = (status) => (e) => { e.stopPropagation(); onReview({ productId: row.product_id, site, status }) }
  const note = run.busy ? <span className="pi-sub pi-working no-copy"><Icon name="refresh" size={11} />{run.running ? progress?.phase || 'waiting' : 'starting'}</span>
    : result?.state === 'failed' ? <span className="pi-sub bad no-copy" title={result.detail}>Refresh failed</span>
      : result?.state === 'stopped' ? <span className="pi-sub no-copy">Refresh stopped</span> : null

  if (v?.state !== 'priced') {
    return (
      <div className="pi-cell">
        {v?.state === 'review' ? <button type="button" className="pi-link" onClick={review('review')} onKeyDown={stop}>Review match</button>
          : v?.state === 'not_available' ? <span className="pi-none" title="Not available: not found on this site, marked as not sold there, or no price shown">—</span>
            : <span className="pi-none" title="Not looked for or not read yet">Not read</span>}
        {note}
      </div>
    )
  }
  const why = doubt(row, v)
  const tip = [toneText(v.price, rowPrices(row)), v.mrp ? `MRP ${inr(v.mrp)}` : null, v.offer_price ? `Offer for some customers ${inr(v.offer_price)} (not compared)` : null,
    `Read ${dt(v.checked)}`, v.earlier ? 'The latest read gave no price, so this is the last one seen' : null, 'Opens the shop page'].filter(Boolean).join('\n')
  return (
    <div className="pi-cell">
      <a className={`pi-price${toneClass(v.price, rowPrices(row))}`} href={v.url} target="_blank" rel="noreferrer noopener" onClick={stop} onKeyDown={stop} title={tip}>
        {inr(v.price)}<span className="sr-only">, {toneText(v.price, rowPrices(row))}</span>
      </a>
      {note || <span className={`pi-sub no-copy${v.earlier ? ' old' : ''}`}>{v.discount > 0 ? `${Math.round(v.discount * 100)}% off · ` : ''}{v.earlier ? `from ${dt(v.checked).split(',')[0]}` : age(v.checked)}</span>}
      {why && <button type="button" className="pi-flag no-copy" onClick={review('matched')} onKeyDown={stop} title={why}>Check match</button>}
    </div>
  )
}

/** Our price against the cheapest shop. */
export function Gap({ ours, theirs, gap }) {
  if (gap == null) return <span className="pi-none">—</span>
  return (
    <span className="pi-gap">
      <b className={gapTone(gap)}>{gapText(gap)}</b>
      <span className="pi-sub no-copy">{diffText(ours, theirs)}</span>
    </span>
  )
}
