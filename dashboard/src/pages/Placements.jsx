import { day, dt, dur, inr, num, pct, useApi, useFilters, usePersisted } from '../api'
import { Badge, Card, ExportBtn, Kpi, Loading, Table } from '../ui'
import MultiSelect, { FilterTags } from '../components/MultiSelect'

const FILTERS = [['placement', 'Placement'], ['platform', 'App'], ['audience', 'Audience'], ['media', 'Image or video'], ['campaign', 'Campaign'], ['adset', 'Ad set'], ['ad', 'Ad']]
const SPECIAL = ['__none', '__cut', '__unfilled']
const WHY = { 'rule:non_india': 'visits from outside India', 'rule:staff_orders': 'staff orders', 'rule:bots': 'bots' }
const why = (r) => WHY[r] || r.replace(/^rule:/, '').replace(/[_:]/g, ' ')
const share = (n, rate) => <span>{num(n)} <span className="muted">{pct(rate, rate && rate < 0.1 ? 1 : 0)}</span></span>

/** The ads and latest visits of the chosen placement. */
function Detail({ row, params, onClose }) {
  const f = useFilters()
  const s = useApi('/meta/placements/detail', { ...params, key: row.k })
  return (
    <Card title={row.label} sub="its ads, and the latest 100 visits, under the filters above" right={<button type="button" className="btn small" onClick={onClose}>Close</button>}>
      <Loading state={s}>
        {(d) => (
          <div style={{ display: 'grid', gap: 14 }}>
            {row.hidden > 0 && <div className="banner" style={{ margin: 0 }}><span><b>{num(row.hidden)} visits from this placement are hidden traffic</b> and not counted: {d.hidden_reasons.map((r) => `${why(r.reason)} (${num(r.n)})`).join(', ')}. Untick “Hide internal traffic” in Report filters to include them.</span></div>}
            <Table scroll id="placement-ads" rows={d.ads} empty="No counted visit." cols={[
              { label: 'Ad', sortBy: 'label', render: (r) => <div style={{ maxWidth: 260 }}><div className="trunc" title={r.label}>{r.label}</div><div className="muted trunc" style={{ fontSize: 11.5 }} title={`${r.campaign_label} · ${r.adset_label}`}>{r.campaign_label} · {r.adset_label}</div></div> },
              { label: 'Visits', num: true, sortBy: 'visits', render: (r) => num(r.visits) },
              { label: 'Viewed a product', num: true, sortBy: 'product', render: (r) => share(r.product, r.product_rate) },
              { label: 'Added to cart', num: true, sortBy: 'carts', render: (r) => share(r.carts, r.cart_rate) },
              { label: 'Orders', num: true, sortBy: 'orders', render: (r) => num(r.orders) },
              { label: 'Revenue', num: true, sortBy: 'revenue', render: (r) => (r.revenue ? inr(r.revenue) : '–') },
            ]} />
            <Table scroll id="placement-visits" rows={d.visits} empty="No counted visit." onRow={(r) => f.go('session', { key: r.session_id })} cols={[
              { label: 'Visit', cls: 'nw', sortBy: 'at', render: (r) => dt(r.at) },
              { label: 'Ad', render: (r) => <div className="trunc" style={{ maxWidth: 220 }} title={`${r.campaign_label} · ${r.ad_label}`}>{r.ad_label}</div> },
              { label: 'Landed on', render: (r) => <div className="mono trunc" style={{ maxWidth: 200 }} title={r.landing_path}>{r.landing_path}</div> },
              { label: 'Time', num: true, sortBy: 'duration_s', render: (r) => dur(r.duration_s) },
              { label: 'Did', render: (r) => (r.f_checkout ? <Badge tone="good">reached checkout</Badge> : r.f_cart ? <Badge tone="good">added to cart</Badge> : r.f_product ? <Badge>viewed a product</Badge> : <span className="muted">–</span>) },
              { label: 'Place', render: (r) => [r.city, r.is_app ? 'App' : r.device].filter(Boolean).join(' · ') || '–' },
            ]} />
          </div>
        )}
      </Loading>
    </Card>
  )
}

/** Where on Facebook and Instagram the ads were shown, from the parameters on our ad links, and what those visitors did. */
export default function Placements() {
  const [picked, setPicked] = usePersisted('placements.filters', {})
  const [open, setOpen] = usePersisted('placements.open', '')
  const params = Object.fromEntries(FILTERS.map(([k]) => [k, picked[k]]).filter(([, v]) => v?.length))
  const s = useApi('/meta/placements', params)
  const set = (k, v) => setPicked({ ...picked, [k]: v })
  return (
    <Loading state={s}>
      {(d) => {
        if (!d.ready) return <div className="banner">Placements are built from your event data. Press <b>Refresh dashboard</b> (top right) once to build them.</div>
        const t = d.totals
        const rows = [...d.rows].sort((a, b) => SPECIAL.includes(a.k) - SPECIAL.includes(b.k) || b.visits - a.visits)
        const tags = FILTERS.flatMap(([k, title]) => (picked[k] || []).map((v) => ({
          key: `${k}:${v}`, label: `${title}: ${d.options[k].find((o) => o.value === v)?.label || v}`, remove: () => set(k, picked[k].filter((x) => x !== v)),
        })))
        const current = rows.find((r) => r.k === open)
        const detailParams = { ...params, placement: undefined }
        return (
          <>
            <div className="fs-bar" role="group" aria-label="Placement filters">
              {FILTERS.map(([k, title]) => <MultiSelect key={k} label={title} options={d.options[k]} value={picked[k] || []} onChange={(v) => set(k, v)} />)}
            </div>
            <FilterTags items={tags} onClear={() => setPicked({})} />
            <div className="muted" style={{ fontSize: 12 }}>
              {num(t.recorded)} of {num(t.visits)} Meta ad visits here ({pct(t.visits ? t.recorded / t.visits : 0, 0)}) name their placement.
              {d.recorded_since ? ` Ad links began to carry it on ${day(String(d.recorded_since))}; earlier visits show as “Not recorded”.` : ' No ad link has carried it yet.'}
              {t.hidden > 0 ? ` ${num(t.hidden)} hidden-traffic visits are not counted.` : ''}
            </div>
            <div className="kpis">
              <Kpi label="Meta ad visits" value={num(t.visits)} note={`${num(t.visitors)} visitors`} />
              <Kpi label="Viewed a product" value={pct(t.product_rate, 0)} note={`${num(t.product)} visits`} />
              <Kpi label="Added to cart" value={pct(t.cart_rate, 1)} note={`${num(t.carts)} visits · ${num(t.checkouts)} reached checkout`} />
              <Kpi label="Orders" value={num(t.orders)} note={`${inr(t.revenue)} revenue`} />
            </div>
            <Card title="Ad placements" sub="where the ad was shown, and what those visitors did · click a placement for its ads and visits"
              right={<ExportBtn name="ad-placements" rows={rows} fields={[['Placement', 'label'], ['Visitors', 'visitors'], ['Visits', 'visits'], ['Left at once', 'bounced'], ['Viewed a product', 'product'], ['Added to cart', 'carts'], ['Reached checkout', 'checkouts'], ['Finished quiz', 'quiz'], ['Orders', 'orders'], ['Revenue', 'revenue'], ['Hidden visits', 'hidden']]} />}>
              <Table id="placements" scroll pinFirst rows={rows} resetKey={JSON.stringify(params)} onRow={(r) => setOpen(open === r.k ? '' : r.k)} rowClass={(r) => (open === r.k ? 'active' : '')}
                empty="No Meta ad visit matches these dates and filters." cols={[
                  { label: 'Placement', sortBy: 'label', render: (r) => <b>{r.label}</b> },
                  { label: 'Visitors', num: true, sortBy: 'visitors', render: (r) => num(r.visitors) },
                  { label: 'Visits', num: true, sortBy: 'visits', render: (r) => num(r.visits) },
                  { label: 'Left at once', num: true, sortBy: 'bounce_rate', render: (r) => (r.visits ? pct(r.bounce_rate, 0) : '–') },
                  { label: 'Viewed a product', num: true, sortBy: 'product_rate', render: (r) => share(r.product, r.product_rate) },
                  { label: 'Added to cart', num: true, sortBy: 'cart_rate', render: (r) => share(r.carts, r.cart_rate) },
                  { label: 'Checkout', num: true, sortBy: 'checkouts', render: (r) => num(r.checkouts) },
                  { label: 'Orders', num: true, sortBy: 'orders', render: (r) => num(r.orders) },
                  { label: 'Revenue', num: true, sortBy: 'revenue', render: (r) => (r.revenue ? inr(r.revenue) : '–') },
                  { label: 'Typical visit', num: true, hidden: true, sortBy: 'median_s', render: (r) => dur(r.median_s) },
                  { label: 'Finished quiz', num: true, hidden: true, sortBy: 'quiz', render: (r) => num(r.quiz) },
                  { label: 'Hidden', num: true, sortBy: 'hidden', render: (r) => (r.hidden ? <span className="muted">{num(r.hidden)}</span> : '–') },
                ]} />
            </Card>
            {current && <Detail row={current} params={detailParams} onClose={() => setOpen('')} />}
            <div className="muted" style={{ fontSize: 12 }}>These are your own tracked visits and orders. Spend and impressions per placement come only from Meta and are not shown here.</div>
          </>
        )
      }}
    </Loading>
  )
}
