import { useEffect, useMemo, useState } from 'react'
import { day, inr, num, pct } from '../../api'
import { Card, Chips, ExportBtn, Search, Table } from '../../ui'
import { OfferChecks, ToneLegend, withOffers, rowPrices, toneClass, toneText, Gap, RefreshButton, SITES, STATE_TEXT, ShopPrice, Thumb, rowDoubtful, siteName, useNarrow } from './common'

const SORTS = [
  ['name', 'Name (A–Z)', null],
  ['gap', 'We cost most extra first', (r) => r.gap],
  ['rupees', 'Biggest rupee difference', (r) => (r.cheapest_price != null && r.our_price != null ? r.our_price - r.cheapest_price : null)],
  ['revenue', 'Highest revenue', (r) => r.revenue],
  ['views', 'Most viewed', (r) => r.views],
]
const CARDS = 30  // product cards drawn at a time on a phone
const platforms = (r) => (r.lowest ? r.lowest.on.map((k) => (k === 'ours' ? 'Roopsee' : siteName(k))).join(', ') : '')
/** A lowest price far under ours may be a wrong page or a combo: say so, never hide it. */
const oddLow = (r) => r.lowest && r.our_price && r.lowest.price < r.our_price * 0.65

const exportFields = [['Product id', 'product_id'], ['Product', 'name'], ['Brand', 'brand'], ['Size', 'size'], ['Our price', 'our_price'], ['Our MRP', 'our_mrp'],
  ...SITES.flatMap(([k, l]) => [[`${l} price`, (r) => r.sites[k]?.price ?? ''], [`${l} MRP`, (r) => r.sites[k]?.mrp ?? ''], [`${l} status`, (r) => STATE_TEXT[r.sites[k]?.state] || ''], [`${l} link`, (r) => r.sites[k]?.url ?? '']]),
  ['Cheapest site', 'cheapest_site'], ['Cheapest price', 'cheapest_price'], ['Lowest ever', (r) => r.lowest?.price ?? ''], ['Lowest on', platforms], ['Lowest last seen', (r) => (r.lowest ? String(r.lowest.at).slice(0, 10) : '')], ['Our gap', 'gap'], ['Views', 'views'], ['Add to cart', 'carts'], ['Orders', 'orders'], ['Revenue', 'revenue']]

function ProductCards({ rows, resetKey, onOpen, onReview }) {
  const [count, setCount] = useState(CARDS)
  useEffect(() => setCount(CARDS), [resetKey])
  if (!rows.length) return <div className="empty">No product matches these filters.</div>
  return (
    <div className="pi-cards">
      {rows.slice(0, count).map((r) => (
        <article key={r.product_id} className="pi-card">
          <div className="pi-card-head">
            <button type="button" className="pi-card-open" onClick={() => onOpen(r.product_id)} aria-label={`Price history of ${r.name}`}>
              <Thumb image={r.image} />
              <span><span className="pi-name">{r.name}</span><span className="pi-sub">{r.brand}{r.size ? ` · ${r.size}` : ''}</span></span>
            </button>
            <RefreshButton productId={r.product_id} name={r.name} />
          </div>
          <div className="pi-card-ours">
            <span>Roopsee <b className={`pi-price${toneClass(r.our_price, rowPrices(r))}`}>{inr(r.our_price)}</b></span>
            <Gap ours={r.our_price} theirs={r.cheapest_price} gap={r.gap} />
          </div>
          <div className="pi-card-shops">
            {SITES.map(([k, label]) => <div key={k}><span className="pi-sub">{label}</span><ShopPrice row={r} site={k} onReview={onReview} /></div>)}
          </div>
          {r.lowest && <span className="pi-sub">Lowest ever <b>{inr(r.lowest.price)}</b> · {platforms(r)}{oddLow(r) ? ' · check match' : ''}</span>}
        </article>
      ))}
      {count < rows.length && <button type="button" className="btn" onClick={() => setCount(count + CARDS)}>Show more ({num(rows.length - count)} left)</button>}
    </div>
  )
}

export default function Comparison({ rows: all, rules, offers, setOffers, filters, onOpen, onReview }) {
  const { search, setSearch, brand, setBrand, pos, setPos, active, setActive, check, setCheck, sort, setSort } = filters
  const narrow = useNarrow()
  const rows = useMemo(() => all.map((r) => withOffers(r, offers, rules)), [all, offers, rules])  // our price after the ticked discounts
  const brands = useMemo(() => [...new Set(rows.map((r) => r.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [rows])
  // everything but the position filter, so each position shows how many it would list
  const base = rows.filter((r) => (!brand || r.brand === brand) && (!active || r.views || r.orders)
    && (!search || `${r.name} ${r.brand} ${r.product_id}`.toLowerCase().includes(search.toLowerCase())))
  const doubtful = base.filter(rowDoubtful).length
  const scope = check ? base.filter(rowDoubtful) : base
  const count = (p) => scope.filter((r) => r.position === p).length
  const by = SORTS.find(([k]) => k === sort)?.[2]
  const filtered = scope.filter((r) => !pos || r.position === pos)
  const shown = by ? [...filtered].sort((a, b) => (by(b) ?? -Infinity) - (by(a) ?? -Infinity)) : filtered
  const resetKey = JSON.stringify([search, brand, pos, active, check, sort])
  const filtering = search || brand || pos || active || check
  const clear = () => { setSearch(''); setBrand(''); setPos(''); setActive(false); setCheck(false) }

  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => (
      <div className="pi-product">
        <Thumb image={r.image} />
        <div><div className="pi-name" title={r.name}>{r.name}</div>{' '}<div className="pi-sub">{r.brand}{r.size ? ` · ${r.size}` : ''}</div></div>
      </div>
    ) },
    { label: 'Our price', num: true, sortBy: 'our_price', render: (r) => (
      <div className="pi-cell end" title={r.our_mrp ? `MRP ${inr(r.our_mrp)}` : undefined}><b className={`pi-price ours${toneClass(r.our_price, rowPrices(r))}`} title={toneText(r.our_price, rowPrices(r)) || undefined}>{inr(r.our_price)}</b>{r.our_mrp > r.our_price ? <span className="pi-sub no-copy">{pct(r.our_discount, 0)} off</span> : null}</div>
    ) },
    ...SITES.map(([k, label]) => ({ label, sortBy: (r) => r.sites[k]?.price ?? null, render: (r) => <ShopPrice row={r} site={k} onReview={onReview} /> })),
    { label: 'Lowest ever', num: true, cls: 'nw', sortBy: (r) => r.lowest?.price ?? null, render: (r) => (r.lowest
      ? <div className="pi-cell end" title="The lowest price recorded on any of the four, in all dates"><b>{inr(r.lowest.price)}</b>{oddLow(r) ? <span className="pi-sub no-copy" title="Far below our price: the page may be a combo or the wrong product">check match</span> : null}</div>
      : <span className="muted">–</span>) },
    { label: 'Lowest on', cls: 'nw', sortBy: (r) => platforms(r) || null, render: (r) => (r.lowest
      ? <div>{platforms(r)}<span className="pi-sub no-copy">last on {day(String(r.lowest.at).slice(0, 10))}</span></div>
      : <span className="muted">–</span>) },
    { label: 'Our gap', num: true, cls: 'pi-stick', thCls: 'pi-stick', sortBy: (r) => r.gap ?? null, render: (r) => (
      <div className="pi-gapcell"><Gap ours={r.our_price} theirs={r.cheapest_price} gap={r.gap} /><RefreshButton productId={r.product_id} name={r.name} /></div>
    ) },
    { label: 'Cheapest', cls: 'nw', hidden: true, sortBy: 'cheapest_price', render: (r) => (r.cheapest_site ? <span>{inr(r.cheapest_price)} <span className="muted">{siteName(r.cheapest_site)}</span></span> : <span className="muted">–</span>) },
    { label: 'Views', num: true, sortBy: 'views', render: (r) => num(r.views) },
    { label: 'Add to cart', num: true, sortBy: 'carts', render: (r) => num(r.carts) },
    { label: 'Orders', num: true, sortBy: 'orders', render: (r) => num(r.orders) },
    { label: 'Revenue', num: true, hidden: true, sortBy: 'revenue', render: (r) => inr(r.revenue) },
    { label: 'Category', hidden: true, sortBy: 'category', render: (r) => [r.category, r.type].filter(Boolean).join(' · ') || '–' },
    { label: 'Product id', hidden: true, cls: 'mono nw', render: (r) => r.product_id },
  ]
  return (
    <>
      <div className="pi-filters">
        <Chips value={pos} onChange={setPos} options={[
          { value: '', label: `All ${num(scope.length)}` }, { value: 'dearer', label: `We cost more ${num(count('dearer'))}` }, { value: 'cheaper', label: `We cost less ${num(count('cheaper'))}` },
          { value: 'same', label: `Same price ${num(count('same'))}` }, { value: 'no_data', label: `No competitor price ${num(count('no_data'))}` }]} />
        <OfferChecks value={offers} onChange={setOffers} rules={rules} />
        <div className="pi-filter-row">
          <Search value={search} onChange={setSearch} placeholder="Search a product, brand or product id…" />
          <select className="field" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand"><option value="">All brands</option>{brands.map((b) => <option key={b} value={b}>{b}</option>)}</select>
          <select className="field" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort products">{SORTS.map(([k, label]) => <option key={k} value={k}>Sort: {label}</option>)}</select>
          <button type="button" className={`chip pi-checkchip${check ? ' on' : ''}`} aria-pressed={check} onClick={() => setCheck(!check)} title="Products with a price that may be wrong: unusually low, a combo page, or a very large gap">Check match {num(doubtful)}</button>
          <label className="pi-toggle"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Viewed or sold in these dates</label>
          {filtering && <button type="button" className="pi-link" onClick={clear}>Clear filters</button>}
        </div>
      </div>
      <Card title={`${num(shown.length)} ${shown.length === 1 ? 'product' : 'products'}`} sub={<ToneLegend />}
        right={<ExportBtn name="price-comparison" rows={shown} fields={exportFields} />}>
        {narrow ? <ProductCards rows={shown} resetKey={resetKey} onOpen={onOpen} onReview={onReview} />
          : <div className="pi-table"><Table key={sort} id="prices-compare" scroll pinFirst rows={shown} cols={cols} onRow={(r) => onOpen(r.product_id)} resetKey={resetKey} empty="No product matches these filters." /></div>}
      </Card>
    </>
  )
}
