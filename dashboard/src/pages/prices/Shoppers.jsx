import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, dt, inr, num, pct, useApi, useFilters, usePersisted } from '../../api'
import { Badge, Card, Chips, ExportBtn, Legend as Key, Loading, Search, Table, axis, chartTip } from '../../ui'
import ClarityLink from '../../components/ClarityLink'
import { COLOR, SITES, gapText, gapTone, siteName } from './common'

/** Price vs shoppers: what visitors did next to the price they saw and what the shops asked then. Backend: mi/price_shoppers.py */

const STAGE = { viewed: ['Viewed', ''], added: ['Added to cart', 'warn'], checkout: ['Reached checkout', 'warn'], left: ['Left at checkout', 'bad'], ordered: ['Ordered', 'good'] }
const CART = { complete: 'Complete', 'may be missing items': 'May be missing items', 'not checked': 'Not checked', 'earlier visit': 'From an earlier visit' }
const ACTIVITY = [['views', 'Views'], ['carts', 'Add to cart'], ['checkout', 'Reached checkout'], ['left', 'Left at checkout'], ['orders', 'Orders']]
const NOTE = 'Checkout events carry no product list: the cart is worked out from what was added. “Left” means the visit reached checkout and placed no order. This shows what happened at a price, not why.'

// the combined chart: shop prices keep their colours, shopper activity is told apart by the depth of one grey
const SHADE = { views: 0.16, carts: 0.34, checkout: 0.56, left: 0.82 }
const START = ['views', 'carts', 'orders']

/** Every word typed must be in one of the fields (any order, any case). */
const matches = (text, ...fields) => { const hay = fields.filter(Boolean).join(' ').toLowerCase(); return text.toLowerCase().split(/\s+/).every((w) => hay.includes(w)) }

const money = (v) => (v == null ? <span className="muted">–</span> : inr(v))

const exportFields = [['When', 'at'], ['Name', 'name'], ['Phone', 'phone10'], ['Product', 'product'], ['Brand', 'brand'], ['Stage', (r) => STAGE[r.stage][0]], ['Price seen', 'price'], ['Price from', 'price_source'],
  ['Cheapest shop', (r) => (r.cheapest_site ? siteName(r.cheapest_site) : '')], ['Cheapest price', 'cheapest_price'], ['Gap', (r) => (r.gap == null ? '' : gapText(r.gap))], ['Our price now', 'price_now'], ['Now cheaper by', 'now_cheaper_by'],
  ['Cart total', 'cart_total'], ['Delivery fee', 'delivery_fee'], ['Handling fee', 'handling_fee'], ['Coupon', 'coupon'], ['Payment', 'payment'], ['Cart contents', (r) => CART[r.cart] || ''], ['Bought later', 'bought_later'], ['Session id', 'session_id']]

function Visits({ rows: all, name, title, sub, note = NOTE, withProduct, empty, filters }) {
  const f = useFilters()
  const [search, setSearch] = usePersisted(`prices.shop.q.${name}`, '')
  const rows = search.trim() ? all.filter((r) => matches(search.trim(), r.name, r.phone10, r.session_id, ...(withProduct ? [r.product, r.brand, r.product_id] : []))) : all
  const cols = [
    { label: 'When', cls: 'nw', sortBy: 'at', render: (r) => dt(r.at) },
    { label: 'Clarity', cls: 'nw', render: (r) => (r.started_at ? <ClarityLink r={r} from={f.from} to={f.to} /> : <span className="muted">–</span>) },
    { label: 'Who', cls: 'nw', sortBy: 'name', render: (r) => r.name || (r.phone10 ? <span className="mono">{r.phone10}</span> : <span className="muted">Guest</span>) },
    { label: 'Phone', hidden: !withProduct, cls: 'mono nw', render: (r) => r.phone10 || <span className="muted">–</span> },
    ...(withProduct ? [{ label: 'Product', sortBy: 'product', render: (r) => <div className="trunc" style={{ maxWidth: 240 }} title={r.product}>{r.product}</div> }] : []),
    { label: 'Got to', cls: 'nw', sortBy: 'stage', render: (r) => <Badge tone={STAGE[r.stage][1]}>{STAGE[r.stage][0]}</Badge> },
    { label: 'Price seen', num: true, sortBy: 'price', render: (r) => (r.price ? <span title={r.price_source === 'add to cart' ? 'Sent with the add to cart' : 'Our price at the last refresh before the visit'}>{inr(r.price)}<span className="pi-sub">{r.price_source}</span></span> : <span className="muted">unknown</span>) },
    { label: 'Cheapest shop then', num: true, cls: 'nw', sortBy: 'cheapest_price', render: (r) => (r.cheapest_site ? <span>{inr(r.cheapest_price)}<span className="pi-sub">{siteName(r.cheapest_site)}</span></span> : <span className="muted">unknown</span>) },
    { label: 'Our gap', num: true, sortBy: 'gap', render: (r) => (r.gap == null ? <span className="muted">–</span> : <Badge tone={gapTone(r.gap)}>{gapText(r.gap)}</Badge>) },
    { label: 'Our price now', num: true, cls: 'nw', sortBy: 'price_now', render: (r) => <span>{money(r.price_now)}{r.now_cheaper_by ? <span className="pi-sub">{inr(r.now_cheaper_by)} less than seen</span> : null}</span> },
    { label: 'Cart total', num: true, sortBy: 'cart_total', render: (r) => money(r.cart_total) },
    { label: 'Fees · coupon', cls: 'nw', render: (r) => (r.cart == null ? <span className="muted">–</span> : <span>{r.delivery_fee == null && r.handling_fee == null ? '–' : inr((r.delivery_fee || 0) + (r.handling_fee || 0))} · {r.coupon ? `−${inr(r.coupon)}` : 'none'}</span>) },
    { label: 'Payment', cls: 'nw', sortBy: 'payment', render: (r) => (r.payment === 'failed' ? <Badge tone="bad">failed</Badge> : r.payment || <span className="muted">–</span>) },
    { label: 'Cart contents', cls: 'nw', render: (r) => (r.cart ? <span title={`${r.cart_products} product(s) worked out for this cart`}>{CART[r.cart]}</span> : <span className="muted">–</span>) },
    { label: 'Bought later', cls: 'nw', sortBy: 'bought_later', render: (r) => (r.bought_later ? dt(r.bought_later) : <span className="muted">{r.stage === 'left' ? 'no' : '–'}</span>) },
  ]
  return (
    <div className="pi-visits">
      <Card title={title(rows)} sub={sub} right={<ExportBtn name={name} rows={rows} fields={exportFields} />}>
        <div className="pi-visits-bar">
          <Search value={search} onChange={setSearch} placeholder={withProduct ? 'Search name, phone, product, brand or session id…' : 'Search name, phone or session id…'} />
          {search.trim() && <span className="muted pi-visits-count" role="status">{num(rows.length)} of {num(all.length)} rows match</span>}
          {filters && <div className="pi-visits-filters">{filters}</div>}
        </div>
        <details className="pi-visits-note"><summary>How to read this list</summary><p>{note}</p></details>
        <Table id={`prices-shop-${withProduct ? 'left' : 'product'}`} scroll pinFirst rows={rows} cols={cols} onRow={(r) => f.go('session', { key: r.session_id })} empty={search.trim() && all.length ? 'No row matches the search.' : empty} />
      </Card>
    </div>
  )
}

function DayCharts({ days, selected, onDay }) {
  const click = (s) => { if (s?.activeLabel) onDay(s.activeLabel === selected ? '' : s.activeLabel) }
  const shade = [
    ...days.filter((d) => d.shop_cheaper).map((d) => <ReferenceArea key={d.day} x1={d.day} x2={d.day} fill="var(--critical)" fillOpacity={0.08} ifOverflow="visible" />),
    ...(selected ? [<ReferenceArea key="sel" x1={selected} x2={selected} fill="var(--accent)" fillOpacity={0.18} />] : []),
  ]
  const x = (show) => <XAxis dataKey="day" scale="band" tickFormatter={day} {...axis} tick={show ? axis.tick : false} height={show ? 24 : 4} minTickGap={32} />
  const priced = days.some((d) => d.ours != null || SITES.some(([k]) => d[k] != null))
  const name = (k) => (k === 'ours' ? 'Roopsee' : siteName(k))
  return (
    <div style={{ cursor: 'pointer' }}>
      <b>Price at the end of each day</b>
      {priced ? (
        <div style={{ height: 230 }}>
          <ResponsiveContainer>
            <LineChart data={days} syncId="pi-shop" onClick={click} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              {shade}
              {x(true)}
              <YAxis {...axis} width={58} allowDecimals={false} domain={[(v) => Math.max(0, Math.floor(v * 0.95)), (v) => Math.ceil(v * 1.05)]} tickFormatter={(v) => `₹${num(v)}`} />
              <Tooltip {...chartTip} labelFormatter={day} formatter={(v, n) => [inr(v), name(n)]} />
              <Legend formatter={name} />
              <Line type="step" dataKey="ours" stroke="var(--text-primary)" strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3, strokeDasharray: '0' }} isAnimationActive={false} />
              {SITES.map(([k]) => <Line key={k} type="step" dataKey={k} stroke={COLOR[k]} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />)}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : <div className="empty">No price was recorded for this product in these dates.</div>}
      {ACTIVITY.map(([key, label], i) => {
        const last = i === ACTIVITY.length - 1
        return (
          <div key={key} style={{ marginTop: 8 }}>
            <b style={{ fontSize: 12.5 }}>{label}</b> <span className="muted" style={{ fontSize: 12 }}>{num(days.reduce((a, d) => a + d[key], 0))} {key === 'orders' ? 'in these dates' : 'by day'}</span>
            <div style={{ height: last ? 92 : 72 }}>
              <ResponsiveContainer>
                <BarChart data={days} syncId="pi-shop" onClick={click} margin={{ left: 0, right: 12, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke="var(--grid)" vertical={false} />
                  {shade}
                  {x(last)}
                  <YAxis {...axis} width={58} allowDecimals={false} tickCount={3} domain={[0, (v) => Math.max(1, v)]} />
                  <Tooltip {...chartTip} labelFormatter={day} formatter={(v) => [num(v), label]} />
                  <Bar dataKey={key} fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )
      })}
    </div>
  )
}

const Diamond = ({ cx, cy, value }) => (value ? <path d={`M${cx} ${cy - 6}L${cx + 6} ${cy}L${cx} ${cy + 6}L${cx - 6} ${cy}Z`} fill="var(--text-primary)" stroke="var(--surface-1)" strokeWidth={2} /> : null)

/** Everything about a day, hidden measures included. */
function DayTip({ active, payload }) {
  const d = active && payload?.[0]?.payload
  if (!d) return null
  const prices = [['ours', 'Roopsee'], ...SITES].filter(([k]) => d[k] != null)
  return (
    <div style={{ ...chartTip.contentStyle, padding: '8px 10px', minWidth: 170 }}>
      <b>{day(d.day)}</b>{d.shop_cheaper ? <span className="muted"> · a shop was cheaper</span> : null}
      {prices.length ? prices.map(([k, label]) => <div key={k} className="row-between" style={{ gap: 16 }}><span>{label}</span><span>{inr(d[k])}</span></div>) : <div className="muted">No price recorded</div>}
      <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }} />
      {ACTIVITY.map(([k, label]) => <div key={k} className="row-between" style={{ gap: 16 }}><span>{label}</span><span>{num(d[k])}</span></div>)}
    </div>
  )
}

/** Prices (upper part, left axis) and shopper activity (lower part, right axis) in one chart. */
function CombinedChart({ days, selected, onDay }) {
  const [saved, setShown] = usePersisted('prices.shop.measures', START)
  const shown = new Set(saved)
  const toggle = (k) => setShown(shown.has(k) ? saved.filter((x) => x !== k) : [...saved, k])
  const click = (s) => { if (s?.activeLabel) onDay(s.activeLabel === selected ? '' : s.activeLabel) }
  const prices = days.flatMap((d) => [d.ours, ...SITES.map(([k]) => d[k])]).filter((v) => v != null)
  const lo = prices.length ? Math.min(...prices) : 0
  const hi = prices.length ? Math.max(...prices) : 1
  const span = Math.max(hi - lo, hi * 0.08, 1)
  const priceRange = [Math.max(0, Math.floor((lo - span * 1.3) / 10) * 10), Math.ceil((hi + span * 0.15) / 10) * 10]  // room below the lines for the bars
  const most = Math.max(1, ...days.flatMap((d) => [...shown].map((k) => d[k] || 0)))
  const bar = (k, extra) => shown.has(k) && <Bar key={k} yAxisId="count" dataKey={k} fill="var(--text-primary)" fillOpacity={SHADE[k]} radius={[3, 3, 0, 0]} isAnimationActive={false} {...extra} />
  const front = ['carts', 'checkout', 'left']
  const swatch = (k) => (k === 'orders'
    ? <i aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, marginRight: 6, background: 'var(--text-primary)', transform: 'rotate(45deg)' }} />
    : <i aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, marginRight: 6, borderRadius: 2, background: 'var(--text-primary)', opacity: SHADE[k] }} />)
  return (
    <>
      <div className="chip-row" role="group" aria-label="Measures shown" style={{ marginBottom: 8 }}>
        <span className="muted" style={{ fontSize: 12 }}>Show</span>
        {ACTIVITY.map(([k, label]) => <button type="button" key={k} className={`chip ${shown.has(k) ? 'on' : ''}`} aria-pressed={shown.has(k)} onClick={() => toggle(k)}>{swatch(k)}{label}</button>)}
      </div>
      <Key items={[['Roopsee (dashed)', 'var(--text-primary)'], ...SITES.map(([k, label]) => [label, COLOR[k]])]} />
      <div className="row-between muted" style={{ fontSize: 11.5, marginTop: 6 }}><span>Price (₹)</span><span>Visits / orders</span></div>
      <div style={{ height: 420, cursor: 'pointer' }}>
        <ResponsiveContainer>
          <ComposedChart data={days} onClick={click} barGap={1} margin={{ left: 0, right: 0, top: 8, bottom: 0 }}>
            <CartesianGrid yAxisId="price" stroke="var(--grid)" vertical={false} />
            {days.filter((d) => d.shop_cheaper).map((d) => <ReferenceArea key={d.day} yAxisId="price" x1={d.day} x2={d.day} fill="var(--critical)" fillOpacity={0.08} ifOverflow="visible" />)}
            {selected && <ReferenceArea yAxisId="price" x1={selected} x2={selected} fill="var(--accent)" fillOpacity={0.18} />}
            <XAxis dataKey="day" scale="band" tickFormatter={day} {...axis} minTickGap={32} />
            <XAxis xAxisId="behind" dataKey="day" hide />
            <YAxis yAxisId="price" {...axis} width={58} allowDecimals={false} domain={priceRange} allowDataOverflow tickFormatter={(v) => `₹${num(v)}`} />
            <YAxis yAxisId="count" orientation="right" {...axis} width={42} allowDecimals={false} domain={[0, most * 2]} />
            <Tooltip content={<DayTip />} cursor={{ fill: 'var(--surface-2)', opacity: 0.5 }} />
            {bar('views', { xAxisId: 'behind', maxBarSize: 30 })}
            {front.map((k) => bar(k, { maxBarSize: 8 }))}
            <Line yAxisId="price" type="step" dataKey="ours" stroke="var(--text-primary)" strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3, strokeDasharray: '0' }} isAnimationActive={false} />
            {SITES.map(([k]) => <Line key={k} yAxisId="price" type="step" dataKey={k} stroke={COLOR[k]} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />)}
            {shown.has('orders') && <Line yAxisId="count" dataKey={(d) => d.orders || null} name="orders" stroke="none" dot={<Diamond />} activeDot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {!prices.length && <div className="muted" style={{ fontSize: 12 }}>No price was recorded for this product in these dates.</div>}
      <div className="muted" style={{ fontSize: 12 }}>Prices and counts use different scales: where a line crosses a bar means nothing.</div>
    </>
  )
}

function Product({ id, rev }) {
  const s = useApi('/prices/shoppers/product', { product_id: id, rev })
  const [selected, setSelected] = useState('')
  const [stage, setStage] = useState('acted')
  const [layout, setLayout] = usePersisted('prices.shop.graphs', 'separate')
  const f = useFilters()
  useEffect(() => setSelected(''), [id, f.from, f.to])
  return (
    <Loading state={s}>
      {(d) => {
        if (!d.totals || d.product.product_id !== id) return <div className="skeleton" style={{ height: 320 }} />
        const rows = d.visits.filter((r) => (!selected || r.day === selected)
          && (stage === 'all' || (stage === 'acted' ? r.added || r.checkout : stage === 'left' ? r.stage === 'left' : stage === 'checkout' ? r.checkout : r.added)))
        const pick = (x) => { setSelected(x); if (x) setStage('all') }
        return (
          <>
            <div className="scorecards">
              {ACTIVITY.map(([k, label]) => <div key={k} className="sc static"><span className="sc-label">{label}</span><span className="sc-value">{num(d.totals[k])}</span><span className="sc-note">{k === 'orders' ? 'valid orders' : 'visits'}</span></div>)}
            </div>
            <Card title="Prices and shoppers by day" sub="Red shading: a shop was more than 1% cheaper than us that day. Click a day to list its visits."
              right={<Chips value={layout} onChange={setLayout} options={[{ value: 'separate', label: 'Separate graphs' }, { value: 'combined', label: 'Combined chart' }]} />}>
              {!d.days.length ? <div className="empty">Nothing recorded for this product in these dates.</div>
                : layout === 'separate' ? <DayCharts days={d.days} selected={selected} onDay={pick} />
                  : <CombinedChart days={d.days} selected={selected} onDay={pick} />}
            </Card>
            <Visits rows={rows} name="product-visits" title={(r) => `${num(r.length)} ${r.length === 1 ? 'visit' : 'visits'}${selected ? ` on ${day(selected)}` : ''}`} sub="Click a row for the full session"
              empty="No visit matches. Try “All, with views only” or another day."
              filters={<>
                <label><span>Day</span>
                  <select className="field" value={selected} onChange={(e) => setSelected(e.target.value)} aria-label="Day"><option value="">All days</option>{d.days.filter((x) => x.views || x.carts || x.checkout).map((x) => <option key={x.day} value={x.day}>{day(x.day)}</option>)}</select>
                </label>
                <label><span>Got to</span>
                  <select className="field" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="How far the visit got">
                    <option value="acted">Added or reached checkout</option><option value="added">Added to cart</option><option value="checkout">Reached checkout</option><option value="left">Left at checkout</option><option value="all">All, with views only</option>
                  </select>
                </label>
              </>} />
          </>
        )
      }}
    </Loading>
  )
}

export default function Shoppers({ rev, productId, setProductId }) {
  const s = useApi('/prices/shoppers', { rev })
  const [view, setView] = usePersisted('prices.shop.view', 'graph')
  const [find, setFind] = usePersisted('prices.shop.find', '')
  return (
    <Loading state={s}>
      {(d) => {
        const winback = d.left.filter((r) => r.now_cheaper_by)
        const found = find.trim() ? d.products.filter((p) => matches(find.trim(), p.name, p.brand, p.product_id)) : d.products
        const chosen = found.some((p) => p.product_id === productId)
        // a search shows its best match (the most viewed) unless the chosen product is among the matches
        const current = chosen ? productId : find.trim() ? found[0]?.product_id : productId || found[0]?.product_id
        const listed = found.some((p) => p.product_id === current)
        return (
          <>
            <Chips value={view} onChange={setView} options={[{ value: 'graph', label: 'Product graph' }, { value: 'left', label: `Left at checkout ${num(d.left.length)}` }, { value: 'winback', label: `Win-back ${num(winback.length)}` }, { value: 'bands', label: 'Price gap bands' }]} />
            {view === 'graph' && (current ? (
              <>
                <div className="pi-filter-row">
                  <Search value={find} onChange={setFind} placeholder="Search a product, brand or product id…" />
                  <select className="field" value={current} onChange={(e) => setProductId(e.target.value)} aria-label="Product" style={{ maxWidth: 620 }}>
                    {!listed && <option value={current}>{current} (no activity in these dates)</option>}
                    {found.map((p) => <option key={p.product_id} value={p.product_id}>{`${p.name} · ${num(p.views)} views, ${num(p.carts)} carts, ${num(p.left)} left, ${num(p.orders)} orders`}</option>)}
                  </select>
                  {find.trim() && <span className="muted" style={{ fontSize: 12 }}>{num(found.length)} of {num(d.products.length)} products match</span>}
                </div>
                <Product key={current} id={current} rev={rev} />
              </>
            ) : find.trim() ? (
              <>
                <div className="pi-filter-row"><Search value={find} onChange={setFind} placeholder="Search a product, brand or product id…" /></div>
                <div className="empty">No product with activity in these dates matches “{find.trim()}”.</div>
              </>
            ) : <div className="empty">No product was viewed or added to a cart in these dates.</div>)}
            {view === 'left' && <Visits withProduct rows={d.left} name="left-at-checkout" title={(r) => `${num(r.length)} products left at checkout, in ${num(new Set(r.map((x) => x.session_id)).size)} visits`}
              sub="One row per product in the cart · click a row for the full session"
              note={`${NOTE} ${d.summary.cart_unknown ? `${num(d.summary.cart_unknown)} of ${num(d.summary.checkout_visits)} checkout visits are not listed: their cart could not be worked out.` : ''}`} empty="Nobody left checkout with a known product in these dates." />}
            {view === 'winback' && <Visits withProduct rows={winback} name="win-back" title={(r) => `${num(r.length)} rows: we are cheaper now than what they saw`}
              sub="Left at checkout, not bought since, and cheaper at Roopsee today than the price they saw"
              note={`Nothing is sent to anyone: export the list to follow up. ${NOTE}`} empty="No one who left saw a higher price than today’s in these dates." />}
            {view === 'bands' && (
              <Card title="Cart rate by price gap, all products" sub={`Each row counts visit–product pairs by how our price compared with the cheapest shop at that moment (readings up to ${d.summary.fresh_hours} h old). ${num(d.summary.band_unknown || 0)} pairs have no price to compare and are left out. Different products fall in different rows, so read differences with care.`}>
                <Table id="prices-shop-bands" rows={d.bands} cols={[
                  { label: 'Price gap', render: (r) => r.label },
                  { label: 'Viewing visits', num: true, render: (r) => num(r.views) },
                  { label: 'Add to cart', num: true, render: (r) => num(r.carts) },
                  { label: 'Cart rate', num: true, render: (r) => (r.views >= 30 ? pct(r.cart_rate, 1) : <span className="muted">not enough data</span>) },
                  { label: 'Reached checkout', num: true, render: (r) => num(r.checkout) },
                  { label: 'Left at checkout', num: true, render: (r) => num(r.left) },
                  { label: 'Ordered', num: true, render: (r) => num(r.ordered) },
                ]} />
              </Card>
            )}
          </>
        )
      }}
    </Loading>
  )
}
