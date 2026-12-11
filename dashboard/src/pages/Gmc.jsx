import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, day, dt, inr, num, pct, useApi, useFilters, usePersisted } from '../api'
import { Badge, Card, Chips, Delta, ExportBtn, Kpi, Legend, Loading, RateBar, Search, Table, axis, chartTip, delta } from '../ui'
import { Competitors, Popular, country } from './gmc/Market'

const TRAFFIC = [{ value: '', label: 'All traffic' }, { value: 'ADS', label: 'Ads' }, { value: 'ORGANIC', label: 'Free listings' }]
// the names Merchant Center uses
const TABS = [['traffic', 'Traffic'], ['competitors', 'Competitors'], ['popular', 'Popular products'], ['pricing', 'Pricing'], ['health', 'Product health']]
const VIEWS = [{ value: 'popular', label: 'Popular now' }, { value: 'up', label: 'Trending up' }, { value: 'down', label: 'Trending down' }]
const TOP = 10
const NEAR = 0.05  // a price within 5% of the benchmark counts as similar
// colour follows the traffic type, also when only one is shown
const SOURCES = [{ traffic: 'ADS', key: 'ads', label: 'Ads', color: 'var(--series-1)' }, { traffic: 'ORGANIC', key: 'free', label: 'Free listings', color: 'var(--series-2)' }]
const STATUS = { ELIGIBLE: ['Approved', 'good'], ELIGIBLE_LIMITED: ['Limited', 'warn'], PENDING: ['Pending', 'warn'], NOT_ELIGIBLE_OR_DISAPPROVED: ['Not approved', 'bad'] }
const BANDS = [
  ['dearer', 'More than 5% dearer', (g) => g > NEAR],
  ['similar', 'Within 5%', (g) => Math.abs(g) <= NEAR],
  ['cheaper', 'More than 5% cheaper', (g) => g < -NEAR],
]
const HEALTH = [
  ['attention', 'Need attention', (r) => r.status !== 'ELIGIBLE' || !!r.issues, 'Not approved, limited, pending, or with an issue listed by Google'],
  ['out', 'Out of stock', (r) => r.availability === 'OUT_OF_STOCK', 'Marked out of stock in your product feed'],
  ['HIGH', 'High click potential', (r) => r.click_potential === 'HIGH', 'Google’s estimate of how likely the product is to get clicks, compared with your other products'],
  ['MEDIUM', 'Medium potential', (r) => r.click_potential === 'MEDIUM'],
  ['LOW', 'Low potential', (r) => r.click_potential === 'LOW'],
]

const span = (a, b) => (a === b ? day(a) : `${day(a)} – ${day(b)}`)
const change = (r) => r.clicks - r.prev_clicks
const ctr = (clicks, impressions) => (impressions ? clicks / impressions : null)
const signed = (v, text) => (v > 0 ? `+${text(v)}` : v < 0 ? `−${text(-v)}` : text(0))

/** The rows of one view: by clicks, or by the number of clicks gained or lost. */
function pick(rows, view) {
  if (view === 'up') return rows.filter((r) => change(r) > 0).sort((a, b) => change(b) - change(a) || b.clicks - a.clicks)
  if (view === 'down') return rows.filter((r) => change(r) < 0).sort((a, b) => change(a) - change(b) || b.prev_clicks - a.prev_clicks)
  return rows.filter((r) => r.clicks > 0)
}

const onePlace = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** The change in clicks, written as Merchant Center writes it: a percentage, or "Up from 0". */
const Change = ({ r }) => {
  if (!r.prev_clicks && !r.clicks) return '–'
  const share = r.prev_clicks ? (change(r) / r.prev_clicks) * 100 : null
  const text = share === null ? 'Up from 0' : `${signed(share, (v) => onePlace.format(v))}%`
  return <span title={`${num(r.clicks)} clicks now, ${num(r.prev_clicks)} in the period before`}><Delta d={{ dir: Math.sign(change(r)), text }} /></span>
}

const Product = ({ r }) => (
  <div className="gmc-prod">
    {r.image ? <img src={r.image} alt="" loading="lazy" /> : <span className="gmc-noimg" aria-hidden="true" />}
    <div>
      <div className="gmc-name" title={r.name}>{/^https?:/.test(r.link || '') ? <a href={r.link} target="_blank" rel="noreferrer">{r.name}</a> : r.name}</div>
      <small className="muted">{[r.brand, r.type, r.id].filter(Boolean).join(' · ')}</small>
    </div>
  </div>
)

/** Search box and brand list over a product table. */
function useProductFilter(rows) {
  const [find, setFind] = useState('')
  const [brand, setBrand] = useState('')
  const brands = [...new Set(rows.map((r) => r.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const text = find.trim().toLowerCase()
  const matched = rows.filter((r) => (!brand || r.brand === brand) && (!text || `${r.name} ${r.id} ${r.brand || ''} ${r.type || ''}`.toLowerCase().includes(text)))
  const controls = (
    <>
      <Search value={find} onChange={setFind} placeholder="Search products" />
      <select className="field" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
        <option value="">All brands</option>
        {brands.map((b) => <option key={b} value={b}>{b}</option>)}
      </select>
    </>
  )
  return { matched, controls, filtered: !!(text || brand), key: `${text}|${brand}` }
}

const More = ({ total, all, setAll }) => (total > TOP
  ? <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? `Show top ${TOP}` : `View all ${num(total)}`}</button>
  : null)

/* ---------- traffic ---------- */

function Daily({ title, metric, rows, sources }) {
  return (
    <Card title={title} right={<ExportBtn rows={rows} name={`merchant-center-daily-${metric}`} fields={[['Date', 'date'], ...sources.map((s) => [s.label, `${s.key}_${metric}`])]} />}>
      {sources.length > 1 && <Legend items={sources.map((s) => [s.label, s.color])} />}
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -8 }} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="date" tickFormatter={day} minTickGap={24} {...axis} />
          <YAxis allowDecimals={false} tickFormatter={(v) => (v >= 10000 ? `${Math.round(v / 1000)}K` : num(v))} {...axis} axisLine={false} />
          <Tooltip {...chartTip} labelFormatter={day} formatter={(v, name) => [num(v), name]} />
          {sources.map((s, i) => (
            <Bar key={s.key} dataKey={`${s.key}_${metric}`} name={s.label} stackId="a" fill={s.color} maxBarSize={24} stroke="var(--surface-1)" strokeWidth={rows.length > 60 ? 0 : 1}
              radius={i === sources.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </Card>
  )
}

function ProductClicks({ rows, compare }) {
  const [view, setView] = usePersisted('gmc.traffic.view', 'popular')
  const [all, setAll] = useState(false)
  const shown = compare ? view : 'popular'
  const f = useProductFilter(rows)
  const ordered = pick(f.matched, shown)
  const max = Math.max(1, ...ordered.map((r) => r.clicks))
  const cols = [
    { label: 'Title', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Clicks', num: true, sortBy: 'clicks', render: (r) => <RateBar v={r.clicks} max={max} text={num(r.clicks)} /> },
    ...(compare ? [{ label: 'Change', num: true, sortBy: change, render: (r) => <Change r={r} /> }] : []),
    { label: 'Impressions', num: true, sortBy: 'impressions', render: (r) => num(r.impressions) },
    { label: 'Click rate', num: true, sortBy: (r) => ctr(r.clicks, r.impressions), render: (r) => pct(ctr(r.clicks, r.impressions), 2) },
  ]
  return (
    <Card title="Products" right={<ExportBtn rows={ordered} name="merchant-center-products" fields={[['Product', 'name'], ['Product id', 'id'], ['Brand', 'brand'], ['Type', 'type'], ['Clicks', 'clicks'], ['Clicks before', 'prev_clicks'], ['Impressions', 'impressions'], ['Impressions before', 'prev_impressions']]} />}>
      <div className="gmc-filters">
        {compare && <Chips options={VIEWS} value={view} onChange={setView} />}
        {f.controls}
      </div>
      <Table id="gmc-perf" cols={cols} rows={all ? ordered : ordered.slice(0, TOP)} scroll={all} resetKey={`${shown}|${f.key}`}
        empty={f.filtered ? 'No products match.' : shown === 'popular' ? 'No clicks in this period.' : `No product is trending ${shown} in this period.`} />
      <More total={ordered.length} all={all} setAll={setAll} />
    </Card>
  )
}

function Group({ id, title, sub, label, rows, compare, tabs, name = (r) => r.name }) {
  const [view, setView] = usePersisted(`gmc.${id}.view`, 'popular')
  const [all, setAll] = useState(false)
  const shown = tabs && compare ? view : 'popular'
  const ordered = pick(rows, shown)
  const max = Math.max(1, ...ordered.map((r) => r.clicks))
  const cols = [
    { label, sortBy: name, render: (r) => name(r) },
    { label: 'Clicks', num: true, sortBy: 'clicks', render: (r) => <RateBar v={r.clicks} max={max} text={num(r.clicks)} /> },
    ...(compare ? [{ label: 'Change', num: true, sortBy: change, render: (r) => <Change r={r} /> }] : []),
  ]
  return (
    <Card title={title} sub={sub} right={<ExportBtn rows={ordered} name={`merchant-center-${id}`} fields={[[label, name], ['Clicks', 'clicks'], ['Clicks before', 'prev_clicks'], ['Impressions', 'impressions'], ['Impressions before', 'prev_impressions']]} />}>
      {tabs && compare && <div style={{ marginBottom: 8 }}><Chips options={VIEWS} value={view} onChange={setView} /></div>}
      <Table id={`gmc-${id}`} cols={cols} rows={all ? ordered : ordered.slice(0, TOP)} scroll={all} resetKey={shown}
        empty={shown === 'popular' ? 'No clicks in this period.' : `Nothing is trending ${shown} in this period.`} />
      <More total={ordered.length} all={all} setAll={setAll} />
    </Card>
  )
}

function Traffic({ d, traffic }) {
  const compare = !d.prev_partial
  const t = d.totals
  const vs = (cur, prev, kind) => (compare ? delta(cur, prev, kind) : null)
  const sources = SOURCES.filter((s) => !traffic || s.traffic === traffic)
  return (
    <>
      <div className="kpis">
        <Kpi label="Clicks" value={num(t.clicks)} d={vs(t.clicks, t.prev_clicks)} />
        <Kpi label="Impressions" value={num(t.impressions)} d={vs(t.impressions, t.prev_impressions)} />
        <Kpi label="Click rate" value={pct(ctr(t.clicks, t.impressions), 2)} d={vs(ctr(t.clicks, t.impressions), ctr(t.prev_clicks, t.prev_impressions), 'rate')} />
        <Kpi label="Products clicked" value={num(t.products)} d={vs(t.products, t.prev_products)} />
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
        {span(d.from, d.to)}{compare ? `, compared with ${span(d.prev_from, d.prev_to)}` : '. No comparison: the data does not cover the whole period before.'}
      </div>
      <div className="grid g2 gmc-grid gmc-charts">
        <Daily title="Clicks by day" metric="clicks" rows={d.daily} sources={sources} />
        <Daily title="Impressions by day" metric="impressions" rows={d.daily} sources={sources} />
      </div>
      <ProductClicks rows={d.products} compare={compare} />
      <div className="grid g2 gmc-grid">
        <Group id="brands" title="Brands" label="Brand" rows={d.brands} compare={compare} tabs />
        <Group id="categories" title="Categories of your products" sub="Track customer interest in the categories you sell your products in" label="Category (1st level)" rows={d.categories} compare={compare} tabs />
        <Group id="countries" title="Where your customers are" sub="Find out which countries show the most interest in your products" label="Customer country" rows={d.countries} compare={compare} name={(r) => country(r.key)} />
        <Group id="types" title="Product types" sub="From your catalogue" label="Type" rows={d.types} compare={compare} tabs />
      </div>
    </>
  )
}

/* ---------- price comparison and product health ---------- */

/** Count tiles that filter the table below; pressing the chosen one again shows everything. */
const Tiles = ({ tiles, rows, value, onChange }) => (
  <div className="kpis gmc-tiles">
    {tiles.map(([key, label, test, hint]) => (
      <div key={key} className={`gmc-pick${value === key ? ' on' : ''}`}>
        <Kpi label={label} value={num(rows.filter(test).length)} hint={hint} onClick={() => onChange(value === key ? '' : key)} note={value === key ? 'shown below · press to clear' : 'press to filter'} />
      </div>
    ))}
  </div>
)

function Prices({ rows }) {
  const compared = rows.filter((r) => r.benchmark)
  const [band, setBand] = useState('')
  const test = BANDS.find(([k]) => k === band)?.[2]
  const f = useProductFilter(test ? compared.filter((r) => test(r.gap_share)) : compared)
  const dearer = (r) => (r.gap_share > NEAR ? 1 : 0)
  const ordered = [...f.matched].sort((a, b) => dearer(b) - dearer(a) || b.clicks - a.clicks || b.gap_share - a.gap_share)
  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Your price', num: true, sortBy: 'price', render: (r) => inr(r.price) },
    { label: 'Benchmark', num: true, sortBy: 'benchmark', render: (r) => inr(r.benchmark) },
    { label: 'Difference ₹', num: true, sortBy: 'gap', render: (r) => signed(Math.round(r.gap), inr) },
    {
      label: 'Difference %', num: true, sortBy: 'gap_share',
      render: (r) => <Badge tone={r.gap_share > NEAR ? 'bad' : r.gap_share < -NEAR ? 'good' : ''}>{signed(Math.round(r.gap_share * 100), (v) => `${v}%`)}</Badge>,
    },
    { label: 'Clicks', num: true, sortBy: 'clicks', render: (r) => num(r.clicks) },
  ]
  if (!compared.length) return <Card><div className="empty">Google has sent no price benchmarks yet. Press Sync to read them again.</div></Card>
  return (
    <>
      <Tiles tiles={BANDS.map(([k, label, t]) => [k, label, (r) => t(r.gap_share)])} rows={compared} value={band} onChange={setBand} />
      <Card title="Your price against the benchmark" sub="Benchmark: Google’s typical price for the same product at other sellers. Dearer products with the most clicks come first."
        right={<ExportBtn rows={ordered} name="merchant-center-prices" fields={[['Product', 'name'], ['Product id', 'id'], ['Brand', 'brand'], ['Your price', 'price'], ['Benchmark', 'benchmark'], ['Difference', (r) => r.gap.toFixed(2)], ['Difference %', (r) => (r.gap_share * 100).toFixed(1)], ['Clicks', 'clicks']]} />}>
        <div className="gmc-filters">{f.controls}</div>
        <Table id="gmc-price" cols={cols} rows={ordered} scroll resetKey={`${band}|${f.key}`} empty="No products match." />
      </Card>
    </>
  )
}

function Health({ rows }) {
  const listed = rows.filter((r) => r.status)
  const [only, setOnly] = useState('')
  const test = HEALTH.find(([k]) => k === only)?.[2]
  const f = useProductFilter(test ? listed.filter(test) : listed)
  const weight = (r) => (HEALTH[0][2](r) ? 2 : 0) + (HEALTH[1][2](r) ? 1 : 0)
  const ordered = [...f.matched].sort((a, b) => weight(b) - weight(a) || b.clicks - a.clicks)
  const cols = [
    { label: 'Product', sortBy: 'name', render: (r) => <Product r={r} /> },
    { label: 'Status', sortBy: 'status', render: (r) => <Badge tone={STATUS[r.status]?.[1]}>{STATUS[r.status]?.[0] || r.status}</Badge> },
    { label: 'Issues', sortBy: 'issues', render: (r) => r.issues || '–' },
    { label: 'Stock', sortBy: 'availability', render: (r) => (r.availability === 'OUT_OF_STOCK' ? <Badge tone="warn">Out of stock</Badge> : r.availability === 'IN_STOCK' ? 'In stock' : '–') },
    { label: 'Click potential', sortBy: (r) => ({ HIGH: 3, MEDIUM: 2, LOW: 1 }[r.click_potential] || 0), render: (r) => (r.click_potential ? r.click_potential[0] + r.click_potential.slice(1).toLowerCase() : '–') },
    { label: 'Clicks', num: true, sortBy: 'clicks', render: (r) => num(r.clicks) },
  ]
  if (!listed.length) return <Card><div className="empty">No product status yet. Press Sync to read it.</div></Card>
  return (
    <>
      <Tiles tiles={HEALTH} rows={listed} value={only} onChange={setOnly} />
      <Card title="Products in Merchant Center" sub={`${num(listed.length)} products. Problems and out of stock come first.`}
        right={<ExportBtn rows={ordered} name="merchant-center-health" fields={[['Product', 'name'], ['Product id', 'id'], ['Brand', 'brand'], ['Status', (r) => STATUS[r.status]?.[0] || r.status], ['Issues', 'issues'], ['Stock', 'availability'], ['Click potential', 'click_potential'], ['Clicks', 'clicks'], ['Impressions', 'impressions']]} />}>
        <div className="gmc-filters">{f.controls}</div>
        <Table id="gmc-health" cols={cols} rows={ordered} scroll resetKey={`${only}|${f.key}`} empty="No products match." />
      </Card>
    </>
  )
}

/* ---------- page ---------- */

const Setup = ({ st }) => (
  <Card title="Connect Merchant Center" sub="read only: this dashboard never changes your products or ads">
    <div className="setup">
      <div className="muted" style={{ marginBottom: 8 }}>Done once (details in <span className="mono">docs/google-merchant.md</span>):</div>
      <ol className="setup-steps">
        <li><b>Google Cloud.</b> Enable the <i>Merchant API</i> in a project, create a service account and download its JSON key.</li>
        <li><b>Merchant Center.</b> Settings → Access and services → add the service account&apos;s email address with <i>Admin</i> access.{st.service_account && <> Address: <span className="mono" style={{ wordBreak: 'break-all' }}>{st.service_account}</span></>}</li>
        <li><b>This computer.</b> Save the key as <span className="mono">{st.key_file}</span> {st.key_found ? '(found)' : '(not found yet)'} and add <span className="mono">GMC_ACCOUNT_ID=…</span> to <span className="mono">.env</span> {st.account_id ? '(found)' : '(not found yet)'}.</li>
        <li><b>Register once.</b> <span className="mono">.venv\Scripts\python -m mi.cli gmc register your-google-account@example.com</span>, wait 5 minutes, then reload this page.</li>
      </ol>
    </div>
  </Card>
)

export default function Gmc() {
  const f = useFilters()
  const [traffic, setTraffic] = usePersisted('gmc.traffic', '')
  const [tab, setTab] = usePersisted('gmc.view', 'traffic')
  const status = useApi('/gmc/status', {}, { scoped: false })
  const report = useApi('/gmc/report', { traffic })
  const products = useApi('/gmc/products', { traffic })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const st = status.data
  const running = busy || f.meta?.job?.running
  const sync = async () => {
    setBusy(true)
    setError('')
    try { await api('/gmc/sync', { method: 'POST' }); f.reloadMeta() } catch (e) { setError(e.message) }
    setBusy(false)
  }
  const rows = products.data?.rows || []
  const counts = {
    pricing: rows.filter((r) => r.benchmark && r.gap_share > NEAR).length,
    health: rows.filter((r) => r.status && HEALTH[0][2](r)).length,
  }
  return (
    <div className="stack">
      <div className="chip-row gmc-bar">
        {tab !== 'popular' && <Chips options={TRAFFIC} value={traffic} onChange={setTraffic} />}
        {st?.configured && (
          <div className="gmc-sync">
            <span className="muted" title={st.first_day ? `Account ${st.account_id} · data ${span(st.first_day, st.last_day)}` : `Account ${st.account_id}`}>Synced {st.last_sync ? dt(st.last_sync) : 'never'}</span>
            <button type="button" className="btn small primary" disabled={running} onClick={sync}>{running ? 'Syncing…' : 'Sync'}</button>
          </div>
        )}
      </div>
      {st && !st.configured && <Setup st={st} />}
      {(error || st?.last_error) && <div className="banner err" role="alert">{error || `Last sync had a problem: ${st.last_error}`}</div>}
      <div className="tabs gmc-tabs" role="tablist" aria-label="Merchant Center views">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>
            {label}{counts[key] > 0 && <span className="count-badge" title={key === 'pricing' ? 'Products more than 5% dearer' : 'Products needing attention'}>{counts[key]}</span>}
          </button>
        ))}
      </div>
      {tab === 'traffic' && <Loading state={report}>{(d) => (d.ready ? <Traffic d={d} traffic={traffic} /> : <Card><div className="empty">Nothing from Merchant Center yet. It appears after the first sync.</div></Card>)}</Loading>}
      {tab === 'competitors' && st?.configured && <Competitors traffic={traffic} />}
      {tab === 'popular' && st?.configured && <Popular />}
      {(tab === 'pricing' || tab === 'health') && <Loading state={products}>{(d) => (tab === 'pricing' ? <Prices rows={d.rows} /> : <Health rows={d.rows} />)}</Loading>}
      {tab === 'traffic' && report.data?.data_to && <div className="muted" style={{ fontSize: 12 }}>Merchant Center data runs to {day(report.data.data_to)} and the newest days can still change. The device and internal-traffic filters do not apply here.</div>}
      {(tab === 'pricing' || tab === 'health') && <div className="muted" style={{ fontSize: 12 }}>Prices and product status show the latest sync only.</div>}
    </div>
  )
}
