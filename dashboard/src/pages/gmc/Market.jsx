import { useState } from 'react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, num, pct, useApi, usePersisted } from '../../api'
import { Badge, Card, Chips, ExportBtn, Legend, Loading, Search, Table, axis, chartTip } from '../../ui'

/* The two Merchant Center tabs about the market: what shoppers buy on Google, and who shows up beside you. */

const CATEGORY = 473  // Cosmetics
const AVAILABILITY = { yours: ['In stock', 'good'], out: ['Out of stock', 'warn'], product: ['Product suggestion', ''], brand: ['Brand suggestion', ''] }
const FILTERS = [['yours', 'Your popular products', (r) => r.status === 'yours'], ['suggestions', 'Suggestions', (r) => r.status === 'product' || r.status === 'brand'], ['out', 'Out of stock', (r) => r.status === 'out']]
const DEMAND = { VERY_HIGH: 'Very high', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low', VERY_LOW: 'Very low' }
const regions = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null
export const country = (code) => {
  if (!code || code === 'ZZ' || code === '(not set)') return 'Unknown'
  try { return regions?.of(code) || code } catch { return code }
}
const signedPct = (v) => (v === null || v === undefined ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.round(Math.abs(v) * 100).toLocaleString('en-IN')}%`)

const Move = ({ up, text }) => <span className="delta"><span className={up > 0 ? 'ok' : up < 0 ? 'bad' : ''}>{up > 0 ? '▲' : up < 0 ? '▼' : '■'}</span> {text}</span>

const Rank = ({ r }) => (
  <div title={r.previous_rank ? `Was ${r.previous_rank} the week before` : 'Not ranked the week before'}>
    <b>{r.rank}</b>
    <div className="muted">{r.change === null ? 'new' : <Move up={Math.sign(r.change)} text={r.change ? `${r.change > 0 ? '+' : '−'}${Math.abs(r.change)}` : 'same'} />}</div>
  </div>
)

const Demand = ({ r }) => (
  <span title="Compared with the best seller of this category">
    {DEMAND[r.demand] || '–'}
    {r.demand_change === 'RISER' && <span className="muted"> · <Move up={1} text="rising" /></span>}
    {r.demand_change === 'SINKER' && <span className="muted"> · <Move up={-1} text="falling" /></span>}
  </span>
)

const CategorySelect = ({ d, value, onChange }) => (
  <select className="field" value={value} onChange={(e) => onChange(+e.target.value)} aria-label="Category">
    {(d?.categories || [{ id: value, name: 'Category' }]).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
  </select>
)

/* ---------- popular products and brands ---------- */

function PopularList({ kind }) {
  const [category, setCategory] = usePersisted('gmc.category', CATEGORY)
  const [week, setWeek] = useState('')
  const [only, setOnly] = usePersisted('gmc.popular.status', 'suggestions')
  const [find, setFind] = useState('')
  const state = useApi('/gmc/popular', { kind, category, week: week || undefined }, { scoped: false })
  const brands = kind === 'brands'
  const d = state.data
  const test = FILTERS.find(([k]) => k === only)?.[2] || FILTERS[1][2]
  const text = find.trim().toLowerCase()
  const rows = (d?.rows || []).filter((r) => (brands || test(r)) && (!text || `${r.title || ''} ${r.brand}`.toLowerCase().includes(text)))
  const photos = rows.some((r) => r.image)  // Google sends none: a column of empty boxes helps nobody
  const cols = brands
    ? [
      { label: 'Popularity rank', sortBy: 'rank', render: (r) => <Rank r={r} /> },
      { label: 'Brand', sortBy: 'brand', render: (r) => r.brand },
      { label: 'In your catalogue', sortBy: (r) => (r.yours ? 1 : 0), render: (r) => (r.yours ? <Badge tone="good">Yes</Badge> : 'No') },
      { label: 'Demand', render: (r) => <Demand r={r} /> },
    ]
    : [
      { label: 'Popularity rank', sortBy: 'rank', render: (r) => <Rank r={r} /> },
      {
        label: 'Title', sortBy: 'title',
        render: (r) => (
          <div className="gmc-prod">
            {photos && (r.image ? <img src={r.image} alt="" loading="lazy" /> : <span className="gmc-noimg" aria-hidden="true" />)}
            <div>
              <div className="gmc-name" title={r.title}>{/^https?:/.test(r.link || '') ? <a href={r.link} target="_blank" rel="noreferrer">{r.title}</a> : r.title}</div>
              {r.id && <small className="muted">{r.id}</small>}
            </div>
          </div>
        ),
      },
      { label: 'Brand', sortBy: 'brand', render: (r) => r.brand || '–' },
      { label: 'Availability', sortBy: 'status', render: (r) => <Badge tone={AVAILABILITY[r.status][1]}>{AVAILABILITY[r.status][0]}</Badge> },
      { label: 'Demand', render: (r) => <Demand r={r} /> },
    ]
  const fields = [['Popularity rank', 'rank'], ['Previous rank', 'previous_rank'], ...(brands
    ? [['Brand', 'brand'], ['In your catalogue', (r) => (r.yours ? 'Yes' : 'No')]]
    : [['Title', 'title'], ['Brand', 'brand'], ['Availability', (r) => AVAILABILITY[r.status][0]], ['Product id', 'id']]), ['Demand', (r) => DEMAND[r.demand] || '']]
  return (
    <Card title={brands ? 'Popular brands' : 'Popular products'} sub="What shoppers are buying on Google, from all sellers. Weekly."
      right={<ExportBtn rows={rows} name={`merchant-center-popular-${kind}`} fields={fields} />}>
      <div className="gmc-filters">
        {d && <span className="chip" title="The country most of your clicks come from">Country: {country(d.country)}</span>}
        <CategorySelect d={d} value={category} onChange={(v) => { setCategory(v); setWeek('') }} />
        {d?.weeks?.length > 0 && (
          <select className="field" value={week || d.week} onChange={(e) => setWeek(e.target.value === d.weeks[0] ? '' : e.target.value)} aria-label="Time period">
            {d.weeks.map((w) => <option key={w} value={w}>Week of {day(w)}</option>)}
          </select>
        )}
        <Search value={find} onChange={setFind} placeholder={brands ? 'Search brands' : 'Search products and brands'} />
        {state.loading && d && <span className="muted" role="status">loading…</span>}
      </div>
      {!brands && d && <div style={{ marginBottom: 10 }}><Chips value={only} onChange={setOnly} options={FILTERS.map(([k, label, t]) => ({ value: k, label: `${label} (${num(d.rows.filter(t).length)})` }))} /></div>}
      <Loading state={state}>{() => <Table id={`gmc-popular-${kind}`} cols={cols} rows={rows} scroll resetKey={`${category}|${week}|${only}|${text}`} empty="Nothing in this list." />}</Loading>
    </Card>
  )
}

export function Popular() {
  const [kind, setKind] = usePersisted('gmc.popular.kind', 'products')
  return (
    <>
      <Chips value={kind} onChange={setKind} options={[{ value: 'products', label: 'Popular products' }, { value: 'brands', label: 'Popular brands' }]} />
      <PopularList key={kind} kind={kind} />
    </>
  )
}

/* ---------- competitors ---------- */

const domain = { label: 'Domain', sortBy: 'domain', render: (r) => <span className="nw">{r.domain}{r.you && <> <Badge tone="good">You</Badge></>}</span> }
const rank = { label: 'Rank', num: true, sortBy: 'rank', render: (r) => num(r.rank) }
const overlap = { label: 'Page overlap rate', num: true, sortBy: 'page_overlap', render: (r) => (r.you ? '–' : pct(r.page_overlap, 0)) }
const higher = { label: 'Higher position rate', num: true, sortBy: 'higher_position', render: (r) => (r.you ? '–' : pct(r.higher_position, 0)) }
const ratio = { label: 'Ads / free ratio', num: true, sortBy: 'ads_organic_ratio', render: (r) => (r.ads_organic_ratio ?? '–') }
const FIELDS = [['Rank', 'rank'], ['Domain', 'domain'], ['Page overlap rate', 'page_overlap'], ['Higher position rate', 'higher_position'], ['Ads / free ratio', 'ads_organic_ratio']]

export function Competitors({ traffic }) {
  const [category, setCategory] = usePersisted('gmc.category', CATEGORY)
  const state = useApi('/gmc/competitors', { category, traffic: traffic || undefined })
  const d = state.data
  const none = 'Google has no competitor data for this category and period.'
  return (
    <>
      <div className="gmc-filters">
        {d && <span className="chip" title="The country most of your clicks come from">Country: {country(d.country)}</span>}
        <CategorySelect d={d} value={category} onChange={setCategory} />
        {d && <span className="muted">{day(d.from)} – {day(d.to)}{state.loading ? ' · loading…' : ''}</span>}
      </div>
      <Loading state={state}>{(v) => (
        <>
          <Card title="Visibility trend" sub="Change in how often products are shown, against the first day. Category: the most visible sellers together."
            right={<ExportBtn rows={v.trend} name="merchant-center-visibility" fields={[['Date', 'date'], ['You', 'you'], ['Category', 'category']]} />}>
            <Legend items={[['You', 'var(--series-1)'], ['Category', 'var(--series-2)']]} />
            {v.trend.length ? (
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={v.trend} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--grid)" />
                  <XAxis dataKey="date" tickFormatter={day} minTickGap={24} {...axis} />
                  <YAxis tickFormatter={signedPct} width={56} {...axis} axisLine={false} />
                  <Tooltip {...chartTip} labelFormatter={day} formatter={(val, name) => [signedPct(val), name]} />
                  <Line dataKey="category" name="Category" stroke="var(--series-2)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                  <Line dataKey="you" name="You" stroke="var(--series-1)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : <div className="empty">{none}</div>}
          </Card>
          <Card title="Similar to you" sub="Sellers closest to you in how often they are shown"
            right={<ExportBtn rows={v.similar} name="merchant-center-competitors" fields={[...FIELDS, ['Relative visibility', 'relative_visibility']]} />}>
            <Table id="gmc-similar" rows={v.similar} empty={none} rowClass={(r) => (r.you ? 'gmc-you' : '')}
              cols={[rank, domain, { label: 'Relative visibility', num: true, sortBy: 'relative_visibility', render: (r) => (r.you ? '–' : signedPct(r.relative_visibility)) }, overlap, higher, ratio]} />
          </Card>
          <Card title="Top merchants" sub="The most visible sellers in this category" right={<ExportBtn rows={v.top} name="merchant-center-top-merchants" fields={FIELDS} />}>
            <Table id="gmc-top" rows={v.top} empty={none} rowClass={(r) => (r.you ? 'gmc-you' : '')} cols={[rank, domain, overlap, higher, ratio]} scroll />
          </Card>
          <div className="muted" style={{ fontSize: 12 }}>
            <b>Page overlap rate</b>: how often they appear on the same page as you. <b>Higher position rate</b>: how often they are placed above you.{' '}
            <b>Relative visibility</b>: how much more or less often they are shown than you. <b>Ads / free ratio</b>: their showings in ads against free listings, rounded by Google.
          </div>
        </>
      )}</Loading>
    </>
  )
}
