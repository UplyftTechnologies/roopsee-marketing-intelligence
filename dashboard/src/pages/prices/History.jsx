import { Fragment, useEffect, useRef, useState } from 'react'
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, dt, inr, num, pct, useApi } from '../../api'
import { Chips, Loading, axis, chartTip } from '../../ui'
import Icon from '../../components/Icon'
import { COLOR, OfferChecks, offerPrice, withOffers, rowPrices, toneClass, toneText, Gap, RefreshButton, SITES, Thumb, age, doubt, outcomeLines, siteName, useProductRun } from './common'

const RANGES = [{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'all', label: 'All' }]

/** One shop now: price, difference, when it was read, and the way to open or fix the match. */
function ShopCard({ product, site, label, onFix, readOnly }) {
  const v = product.sites[site]
  const run = useProductRun(product.product_id)
  const priced = v?.state === 'priced'
  const why = doubt(product, v)
  const tone = priced ? toneClass(v.price, rowPrices(product)) : ''
  const progress = run.running ? run.sites?.[site]?.phase : null
  const result = !run.running && run.sites ? outcomeLines({ sites: run.sites }).find((x) => x.site === site) : null
  const status = v?.state === 'review' ? 'review' : priced ? 'matched' : 'none'
  return (
    <div className={`pi-shopcard${tone}`} title={priced ? toneText(v.price, rowPrices(product)) || undefined : undefined}>
      <div className="pi-shopcard-head"><i style={{ background: COLOR[site] }} /><b>{label}</b>{tone === ' tone-green' && <span className="badge pi-low tone-green">Cheapest</span>}</div>
      {priced ? (
        <>
          <div className="pi-shopcard-price">{inr(v.price)}{v.mrp > v.price && <span className="pi-sub"><s>{inr(v.mrp)}</s> {pct(v.discount, 0)} off</span>}</div>
          <Gap ours={product.our_price} theirs={v.price} gap={v.gap} />
          <span className="pi-sub">{v.earlier ? `Last price seen ${dt(v.checked)}` : `Read ${age(v.checked)}`}{v.offer_price ? ` · offer ${inr(v.offer_price)}` : ''}</span>
          {why && <span className="pi-warn">{why}</span>}
        </>
      ) : (
        <span className="pi-sub">{v?.state === 'review' ? 'A suggested page is waiting for your review.' : v?.state === 'not_available' ? 'Not available on this site.' : 'Not read yet.'}</span>
      )}
      {progress && <span className="pi-sub pi-working"><Icon name="refresh" size={11} />{progress}</span>}
      {result && <span className={`pi-sub${result.bad ? ' bad' : ''}`}>Last refresh: {result.text}</span>}
      <div className="pi-shopcard-actions">
        {priced && <a href={v.url} target="_blank" rel="noreferrer noopener">Open page ↗</a>}
        {!readOnly && <button type="button" className="pi-link" onClick={() => onFix({ productId: product.product_id, site, status })}>{v?.state === 'review' ? 'Review match' : priced ? 'Fix match' : 'Add a link'}</button>}
      </div>
    </div>
  )
}

function Graph({ data: d, product, mark, offers, rules }) {
  const [range, setRange] = useState('all')
  const steps = new Map()  // one row of the graph per refresh: our price and each shop's
  const step = (p) => {
    const key = p.run ?? p.day
    if (!steps.has(key)) steps.set(key, { t: new Date(p.run_at || p.at || p.day).getTime() })
    return steps.get(key)
  }
  for (const p of d.points) step(p)[p.site] = p.price
  for (const p of d.own || []) step(p).ours = offerPrice(p.price, offers, rules)
  const every = [...steps.values()].sort((a, b) => a.t - b.t)
  if (!every.length) return <div className="empty">No price has been read for this product yet. Press <b>Refresh</b> above.</div>
  const from = range === 'all' ? 0 : every[every.length - 1].t - Number(range) * 864e5
  const data = every.filter((x) => x.t >= from)
  const hasOwn = data.some((x) => x.ours != null)
  const all = [...data.flatMap((x) => [x.ours, ...SITES.map(([k]) => x[k])]), product.our_price].filter((v) => v != null)
  const pad = Math.max(5, (Math.max(...all) - Math.min(...all)) * 0.15)
  const name = (k) => (k === 'ours' ? 'Roopsee' : siteName(k))
  const date = (t) => day(new Date(t).toISOString())
  const few = (k) => data.length <= 12 || data.filter((x) => x[k] != null).length < 2  // a single reading draws no line: show its point
  return (
    <>
      <div className="pi-graph-head">
        <b>Price history</b>
        <Chips value={range} onChange={setRange} options={RANGES} />
      </div>
      <div className="pi-graph">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ left: 0, right: 12, top: 10, bottom: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={date} {...axis} minTickGap={56} padding={{ left: 12, right: 12 }} />
            <YAxis {...axis} width={58} allowDecimals={false} tickFormatter={(v) => `₹${num(v)}`} domain={[Math.max(0, Math.floor((Math.min(...all) - pad) / 10) * 10), Math.ceil((Math.max(...all) + pad) / 10) * 10]} />
            <Tooltip {...chartTip} labelFormatter={(t) => dt(new Date(t).toISOString())} formatter={(v, n) => [inr(v), name(n)]} />
            <Legend formatter={name} />
            {mark != null && <ReferenceLine x={mark} stroke="var(--accent)" strokeWidth={2} label={{ value: 'this event', position: 'insideTopRight', fontSize: 11, fill: 'var(--text-muted)' }} />}
            {!hasOwn && product.our_price != null && <ReferenceLine y={product.our_price} stroke="var(--text-primary)" strokeDasharray="5 4" label={{ value: 'our price today', position: 'insideTopLeft', fontSize: 11, fill: 'var(--text-muted)' }} />}
            {hasOwn && <Line type="stepAfter" dataKey="ours" stroke="var(--text-primary)" strokeWidth={2.5} strokeDasharray="5 4" dot={few('ours')} connectNulls isAnimationActive={false} />}
            {SITES.map(([k]) => <Line key={k} type="stepAfter" dataKey={k} stroke={COLOR[k]} strokeWidth={2} dot={few(k) ? { r: 3.5 } : false} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="pi-sub">
        {num(data.length)} {data.length === 1 ? 'refresh' : 'refreshes'} shown. Shop prices are their regular prices.
        {every.length < 2 ? ' The lines appear after the next refresh.' : ''}{!hasOwn ? ' Our own price is recorded from the next refresh on; until then the dashed line is today’s.' : ''}
      </div>
    </>
  )
}

/** The pop-up of one product: what each shop asks now, and the graph of every price read. */
/** What was asked at the moment of a session event. */
function Then({ then }) {
  const all = [then.price, ...SITES.map(([k]) => then.shops[k])]
  const cell = (label, v, sub) => (
    <div className={`pi-shopcard${toneClass(v, all)}`} title={toneText(v, all) || undefined}>
      <div className="pi-shopcard-head"><b>{label}</b>{toneClass(v, all) === ' tone-green' && <span className="badge pi-low tone-green">Cheapest then</span>}</div>
      {v == null ? <span className="pi-sub">unknown</span> : <div className="pi-shopcard-price">{inr(v)}</div>}{sub}
    </div>
  )
  return (
    <>
      <b>At the time of this event <span className="muted" style={{ fontWeight: 400 }}>· {dt(then.at)}</span></b>
      <div className="pi-shopcards">
        {cell('Roopsee, as seen', then.price, then.price ? <><Gap ours={then.price} theirs={then.cheapest_price} gap={then.gap} /><span className="pi-sub">{then.price_source === 'recorded' ? 'recorded at a price refresh' : `from the ${then.price_source}`}{then.cheapest_site ? ` · against ${siteName(then.cheapest_site)}` : ''}</span></> : null)}
        {SITES.map(([k, label]) => <Fragment key={k}>{cell(label, then.shops[k], null)}</Fragment>)}
      </div>
      <div className="pi-sub">Only readings up to {then.fresh_hours} hours before the event are used.</div>
      <b>Now</b>
    </>
  )
}

/** `readOnly` (the pop-up on a session page): no refresh or match changes; `then` adds the moment of the event. */
export default function History({ product: regular, rules, offers: pageOffers, rev, onClose, onFix, onShoppers, readOnly, then, onOpenPrices }) {
  const [offers, setOffers] = useState(pageOffers || {})  // starts as the page has it; changes here are for this pop-up only
  const rulesOn = Boolean(rules)  // the discount boxes show wherever the comparison is opened from
  const product = rulesOn ? withOffers(regular, offers, rules) : regular  // `product.our_price` is then the discounted price
  const s = useApi('/prices/history', { product_id: regular.product_id, rev }, { scoped: false })
  const panel = useRef(null)
  useEffect(() => {
    const returnFocus = document.activeElement
    const dialog = panel.current
    dialog?.querySelector('.pi-close')?.focus()
    const key = (e) => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'Tab' || !dialog) return
      const focusable = [...dialog.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]')]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
        e.preventDefault()
        if (e.shiftKey) last.focus()
        else first.focus()
      }
    }
    document.addEventListener('keydown', key)
    const was = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', key); document.body.style.overflow = was; returnFocus?.focus({ preventScroll: true }) }
  }, [onClose])
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card modal pi-modal" role="dialog" aria-modal="true" aria-label={`Price history of ${product.name}`} ref={panel}>
        <div className="pi-modal-head">
          <Thumb image={product.image} size={56} />
          <div className="pi-modal-title">
            <h3>{product.name}</h3>
            <div className="pi-sub">{[product.brand, product.size, product.product_id].filter(Boolean).join(' · ')}</div>
          </div>
          {readOnly ? <button type="button" className="btn small" onClick={() => onOpenPrices(product.product_id)}>Open in Price intelligence</button> : (
            <>
              <button type="button" className="btn small" onClick={() => onShoppers(product.product_id)}>Shopper behaviour</button>
              <RefreshButton productId={product.product_id} name={product.name} label />
            </>
          )}
          <button type="button" className="pi-iconbtn pi-close" onClick={onClose} aria-label="Close" title="Close"><Icon name="close" size={16} /></button>
        </div>
        {rulesOn && <OfferChecks value={offers} onChange={setOffers} rules={rules} price={regular.regular_price ?? regular.our_price} label="Compare Roopsee price after" />}
        {then && <Then then={then} />}
        <div className="pi-shopcards">
          <div className={`pi-shopcard${toneClass(product.our_price, rowPrices(product))}`} title={toneText(product.our_price, rowPrices(product)) || undefined}>
            <div className="pi-shopcard-head"><i style={{ background: 'var(--text-primary)' }} /><b>Roopsee</b>{toneClass(product.our_price, rowPrices(product)) === ' tone-green' && <span className="badge pi-low tone-green">Cheapest</span>}</div>
            <div className="pi-shopcard-price">{inr(product.our_price)}{product.our_mrp > product.our_price && <span className="pi-sub"><s>{inr(product.our_mrp)}</s> {pct(product.our_discount, 0)} off</span>}</div>
            {product.regular_price != null && product.regular_price !== product.our_price && <span className="pi-sub">Regular price {inr(product.regular_price)}</span>}
            <span className="pi-sub">{num(product.views)} views · {num(product.orders)} orders in the report dates</span>
          </div>
          {SITES.map(([k, label]) => <ShopCard key={k} product={product} site={k} label={label} onFix={onFix} readOnly={readOnly} />)}
        </div>
        <Loading state={s}>{(d) => <Graph data={d} product={product} offers={rulesOn ? offers : null} rules={rulesOn ? rules : null} mark={then ? new Date(then.at).getTime() : null} />}</Loading>
      </div>
    </div>
  )
}
