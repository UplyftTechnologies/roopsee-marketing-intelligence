import { useEffect, useState } from 'react'
import { api, inr, num, pct, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Search, Table } from '../ui'
import Review, { statusOf } from './procurement/Review'
import RefreshProduct, { RunCtx } from './procurement/Refresh'
import StatusBar from './procurement/StatusBar'
import { ToneLegend, Thumb, toneClass, toneText } from './prices/common'
import './Prices.css'

const VIEWS = [
  { value: '', label: 'All products' },
  { value: 'found', label: 'Found somewhere' },
  { value: 'cheaper', label: 'Cheaper than our price' },
  { value: 'check', label: 'Matches to check' },
  { value: 'missing', label: 'Not found' },
]
const inView = {
  found: (r) => Object.keys(r.sites).length > 0,
  cheaper: (r) => r.saving > 0,
  check: (r) => Object.values(r.sites).some((v) => !v.sure),
  missing: (r) => !Object.keys(r.sites).length,
}
/** The prices that are coloured against each other: ours, and every shop where this product can really be bought. */
const rowPrices = (r) => [r.our_price, ...Object.values(r.sites).filter((v) => v.sure && v.in_stock).map((v) => v.price)]
const uniq = (rows, key) => [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b))

export default function Procurement() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = usePersisted('procurement.tab', 'compare')
  const [find, setFind] = useState('')
  const [search, setSearch] = usePersisted('procurement.search', '')
  const [brand, setBrand] = usePersisted('procurement.brand', '')
  const [category, setCategory] = usePersisted('procurement.category', '')
  const [site, setSite] = usePersisted('procurement.site', '')
  const [view, setView] = usePersisted('procurement.view', '')

  const reload = () => api('/procurement').then((d) => { setData(d); setError('') }).catch((e) => setError(e.message))
  const running = data?.job.running
  useEffect(() => {  // show what is here, then fetch what other computers added
    reload().then(() => api('/procurement/sync', { method: 'POST' })).then((s) => { if (s.enabled) reload() }).catch((e) => setError(e.message))
  }, [])
  useEffect(() => {
    if (!running) return undefined
    const t = setInterval(reload, 4000)
    return () => clearInterval(t)
  }, [running])

  const send = async (...calls) => {
    setBusy(true)
    try {
      for (const [path, options] of calls) await api(path, { method: 'POST', ...options })
      await reload()
    } catch (e) {
      await reload()
      setError(e.message)
    }
    setBusy(false)
  }
  const refreshOne = (r, k) => ['/procurement/refresh', { params: { product_id: r.product_id, site: k } }]
  const act = (r, k, action, url) => {
    const decide = ['/procurement/match', { body: { product_id: r.product_id, site: k, action, url } }]
    // a confirmed link keeps its price; the other choices need the site read again for this product
    send(...(action === 'confirm' || running ? [decide] : [decide, refreshOne(r, k)]))
  }

  if (!data) return <div className="empty">{error || 'Loading…'}</div>
  const { sites, job } = data
  const q = search.toLowerCase()
  const rows = data.rows
    .filter((r) => (!brand || r.brand === brand) && (!category || r.category === category) && (!site || r.sites[site])
      && (!view || inView[view](r)) && (!q || `${r.name} ${r.brand} ${r.product_id}`.toLowerCase().includes(q)))
    .sort((a, b) => (b.saving ?? -Infinity) - (a.saving ?? -Infinity))

  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => (
      <div className="pi-product" style={{ minWidth: 260 }}>
        <Thumb image={r.image} />
        <div>
          <div className="pi-name" title={r.name}>{r.name}</div>
          <div className="pi-sub">{r.brand}{r.size ? ` · ${r.size}` : ''}</div>
          <button type="button" className="pi-link no-copy" onClick={() => { setFind(r.product_id); setTab('review') }}>Matches</button>
        </div>
        <RefreshProduct r={r} />
      </div>
    ) },
    { label: 'MRP', num: true, sortBy: 'mrp', render: (r) => inr(r.mrp) },
    { label: 'Our price', num: true, sortBy: 'our_price', render: (r) => <b className={`pi-price ours${toneClass(r.our_price, rowPrices(r))}`} title={toneText(r.our_price, rowPrices(r)) || undefined}>{inr(r.our_price)}</b> },
    ...Object.entries(sites).map(([k, label]) => ({ label, num: true, sortBy: (r) => r.sites[k]?.price ?? null, render: (r) => {
      const v = r.sites[k]
      if (!v) return '–'
      const counted = v.sure && v.in_stock
      const tone = counted ? toneText(v.price, rowPrices(r)) : ''
      return (
        <div className="pi-cell end">
          <a className={`pi-price${counted ? toneClass(v.price, rowPrices(r)) : ''}`} href={v.url} target="_blank" rel="noreferrer noopener"
            title={[tone, v.name, `Read ${v.checked.replace('T', ' ')}`].filter(Boolean).join('\n')}>{inr(v.price)}</a>
          {!v.in_stock && <span className="pi-sub">out of stock</span>}
          {!v.sure && <button type="button" className="pi-flag no-copy" onClick={() => { setFind(r.product_id); setTab('review') }}>Check match</button>}
        </div>
      )
    } })),
    { label: 'Buy from', sortBy: (r) => sites[r.best] ?? null, render: (r) => (r.best ? <a href={r.sites[r.best].url} target="_blank" rel="noreferrer noopener">{sites[r.best]} ↗</a> : '–') },
    { label: 'Saving', num: true, sortBy: 'saving', render: (r) => (r.saving == null ? '–' : <span title="Our price minus the best price">{inr(r.saving)} <span className="muted">({pct(r.saving_pct, 0)})</span></span>) },
  ]
  const fields = [['Product id', 'product_id'], ['Product', 'name'], ['Brand', 'brand'], ['Category', 'category'], ['Size', 'size'], ['MRP', 'mrp'], ['Our price', 'our_price'],
    ...Object.entries(sites).flatMap(([k, l]) => [[`${l} price`, (r) => r.sites[k]?.price], [`${l} in stock`, (r) => (r.sites[k] ? (r.sites[k].in_stock ? 'yes' : 'no') : '')],
      [`${l} match`, (r) => (r.sites[k] ? (r.sites[k].sure ? 'sure' : 'check') : '')], [`${l} link`, (r) => r.sites[k]?.url]]),
    ['Buy from', (r) => sites[r.best]], ['Best price', 'best_price'], ['Saving', 'saving']]
  const select = (label, value, set, options) => (
    <select className="field" aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )

  const toReview = data.rows.reduce((n, r) => n + Object.keys(sites).filter((k) => statusOf(r, k) === 'review').length, 0)

  return (
    <RunCtx.Provider value={{ running, product: job.product, refresh: (r) => send(refreshOne(r)) }}>
      <StatusBar data={data} busy={busy} send={send} onReview={(k) => { setFind(''); setSite(k); setTab('review') }} />
      <div className="kpis">
        <Kpi label="Products found" value={`${num(data.rows.filter(inView.found).length)} of ${num(data.rows.length)}`} note="on at least one site" />
        <Kpi label="Can buy cheaper" value={num(data.rows.filter(inView.cheaper).length)} note="in stock, below our price" />
        <Kpi label="Matches to check" value={num(data.rows.filter(inView.check).length)} note="never picked as best" />
        <Kpi label="Prices read" value={data.updated ? data.updated.slice(0, 10) : 'never'} note={data.updated ? data.updated.slice(11, 16) : 'press Refresh all prices'} />
      </div>
      <nav className="pi-tabs" aria-label="Procurement view">
        {[['compare', 'Comparison'], ['review', 'Review matches', toReview]].map(([key, label, count]) => (
          <button type="button" key={key} className={tab === key ? 'on' : ''} aria-pressed={tab === key} onClick={() => { setFind(''); setTab(key) }}>
            {label}{count ? <span className="pi-count">{num(count)}</span> : null}
          </button>
        ))}
      </nav>
      {error && <div className="banner err" role="alert">{error}</div>}
      {job.error && <div className="banner err" role="alert">{job.error}</div>}
      {tab === 'review' && <Review key={find ? 'one' : 'all'} rows={data.rows} sites={sites} act={act} busy={busy} search={find} setSearch={setFind} />}
      {tab !== 'review' && <Card title="Where to buy" sub="Listed retail prices; shipping, coupons and bulk rates are not included. Check the size on the page before ordering."
        right={<ExportBtn rows={rows} fields={fields} name="procurement" />}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <Search value={search} onChange={setSearch} placeholder="Search product, brand or SKU" />
          {select('All brands', brand, setBrand, uniq(data.rows, 'brand').map((x) => [x, x]))}
          {select('All categories', category, setCategory, uniq(data.rows, 'category').map((x) => [x, x]))}
          {select('All sites', site, setSite, Object.entries(sites))}
        </div>
        <Chips options={VIEWS} value={view} onChange={setView} />
        <div className="pi-sub" style={{ margin: '8px 0' }}><ToneLegend /> Out-of-stock and unconfirmed prices are not coloured.</div>
        <Table id="procurement" cols={cols} rows={rows} scroll resetKey={JSON.stringify([search, brand, category, site, view])} />
      </Card>}
    </RunCtx.Provider>
  )
}
