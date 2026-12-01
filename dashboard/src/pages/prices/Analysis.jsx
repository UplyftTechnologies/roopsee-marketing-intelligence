import { dt, inr, num, pct, usePersisted, useApi } from '../../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Loading, Table } from '../../ui'
import { gapText, gapTone, siteName } from './common'

const productCols = (extra = []) => [
  { label: 'Product', sortBy: 'name', render: (r) => <div className="pi-wide-name"><div className="pi-name" title={r.name}>{r.name}</div><div className="pi-sub">{r.brand}{r.size ? ` · ${r.size}` : ''}</div></div> },
  { label: 'Our price', num: true, sortBy: 'our_price', render: (r) => inr(r.our_price) },
  { label: 'Cheapest', cls: 'nw', sortBy: 'cheapest_price', render: (r) => (r.cheapest_site ? `${inr(r.cheapest_price)} · ${siteName(r.cheapest_site)}` : '–') },
  { label: 'Gap', num: true, sortBy: (r) => r.gap ?? null, render: (r) => <Badge tone={gapTone(r.gap)}>{gapText(r.gap)}</Badge> },
  ...extra,
]

const PARTS = [['cheaper', 'We are cheapest', 'good'], ['same', 'Same price', 'same'], ['dearer', 'We are dearer', 'bad']]
/** A bar split into cheapest / same / dearer. With onPick, each part and its caption open the matching products. */
function Split({ values, onPick }) {
  const total = values.cheaper + values.same + values.dearer
  if (!total) return null
  return (
    <div className="pi-split">
      <div className="pi-splitbar" role="img" aria-label={PARTS.map(([k, label]) => `${label}: ${values[k]}`).join(', ')}>
        {PARTS.map(([k, , tone]) => (values[k] ? <i key={k} className={tone} style={{ flexGrow: values[k] }} /> : null))}
      </div>
      {onPick && (
        <div className="pi-splitkeys">
          {PARTS.map(([k, label, tone]) => (
            <button type="button" key={k} onClick={() => onPick(k)} title="Show these products in the comparison">
              <i className={tone} /><b>{num(values[k])}</b> {label} <span>{pct(values[k] / total, 0)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const LISTS = [{ value: 'risk', label: 'Revenue at risk' }, { value: 'sensitive', label: 'Price-sensitive' }, { value: 'changes', label: 'What changed' }]
const GROUPS = [{ value: 'brand', label: 'By brand' }, { value: 'category', label: 'By category' }]

export default function Analysis({ rev, onOpen, onPosition }) {
  const s = useApi('/prices/analysis', { rev })
  const [list, setList] = usePersisted('prices.analysis.list', 'risk')
  const [group, setGroup] = usePersisted('prices.analysis.group', 'brand')
  const open = (r) => onOpen(r.product_id)
  return (
    <Loading state={s}>
      {(d) => {
        const k = d.kpis
        if (!k.compared) return <div className="empty">No competitor prices yet. Press <b>Refresh all prices</b> above, then come back.</div>
        return (
          <>
            <Card title="Where we stand" sub="Our price against the cheapest shop. Select a part to see its products.">
              <Split values={k} onPick={onPosition} />
            </Card>
            <div className="kpis">
              <Kpi label="Products compared" value={num(k.compared)} note={`of ${num(k.products)} in the product sheet`} />
              <Kpi label="We are cheapest (or equal)" value={pct(k.cheapest_share, 0)} note={`${num(k.cheaper)} cheaper · ${num(k.same)} same`} />
              <Kpi label="Dearer by more than 10%" value={num(k.dearer_10)} note={`of ${num(k.dearer)} where we are dearer`} />
              <Kpi label="Typical gap" value={gapText(k.median_gap)} note="our price against the cheapest competitor (median)" />
            </div>
            <Card title="Against each site" sub="products priced on each site · gap = our price against that site's (median) · discount = (MRP − price) / MRP on the same products">
              <Table id="prices-sites" rows={d.sites} cols={[
                { label: 'Site', key: 'label' }, { label: 'Priced', num: true, render: (r) => num(r.priced) }, { label: 'To review', num: true, render: (r) => num(r.review) },
                { label: 'Not available', num: true, render: (r) => num(r.not_available) }, { label: 'Not checked', num: true, hidden: true, render: (r) => num(r.unchecked) },
                { label: 'Cheapest / same / dearer', render: (r) => <div className="pi-sitesplit"><Split values={{ cheaper: r.we_cheaper, dearer: r.we_dearer, same: Math.max(0, r.priced - r.we_cheaper - r.we_dearer) }} /></div> },
                { label: 'Our typical gap', num: true, render: (r) => <Badge tone={gapTone(r.median_gap)}>{gapText(r.median_gap)}</Badge> },
                { label: 'We are dearer', num: true, render: (r) => num(r.we_dearer) }, { label: 'We are cheaper', num: true, render: (r) => num(r.we_cheaper) },
                { label: 'Their discount', num: true, render: (r) => pct(r.their_discount, 0) }, { label: 'Our discount', num: true, render: (r) => pct(r.our_discount, 0) },
                { label: 'With an offer price', num: true, hidden: true, render: (r) => num(r.with_offer) }]} />
            </Card>
            <Chips value={list} onChange={setList} options={LISTS} />
            {list === 'risk' && (
              <Card title="Revenue at risk" sub="products where a competitor is cheaper, ranked by our own revenue and views in the dates at the top"
                right={<ExportBtn name="prices-at-risk" rows={d.at_risk} fields={[['Product', 'name'], ['Brand', 'brand'], ['Our price', 'our_price'], ['Cheapest', 'cheapest_price'], ['Site', 'cheapest_site'], ['Gap', 'gap'], ['Cut needed', 'saving_needed'], ['Revenue', 'revenue'], ['Views', 'views']]} />}>
                <Table key="risk" id="prices-risk" scroll rows={d.at_risk} onRow={open} resetKey="risk" empty="No product that sells or gets views is dearer than a competitor." cols={productCols([
                  { label: 'Cut to match', num: true, sortBy: 'saving_needed', render: (r) => inr(r.saving_needed) }, { label: 'Revenue', num: true, sortBy: 'revenue', render: (r) => inr(r.revenue) },
                  { label: 'Views', num: true, sortBy: 'views', render: (r) => num(r.views) }])} />
              </Card>
            )}
            {list === 'sensitive' && (
              <Card title="Price-sensitive products" sub={`viewed 20+ times, added to cart less than our average (${pct(d.cart_rate, 1)}) and dearer than a competitor: the best repricing candidates`}>
                <Table key="sensitive" id="prices-sensitive" scroll rows={d.price_sensitive} onRow={open} resetKey="sensitive" empty="None right now." cols={productCols([
                  { label: 'Views', num: true, sortBy: 'views', render: (r) => num(r.views) }, { label: 'Cart rate', num: true, sortBy: 'cart_rate', render: (r) => pct(r.cart_rate, 1) }])} />
              </Card>
            )}
            {list === 'changes' && (
              <Card title="What changed since the previous reading" sub="price changes between the last two prices read for a product on a site, biggest first">
                <Table key="changes" id="prices-changes" scroll rows={d.changes} onRow={open} resetKey="changes" empty="No change yet (it needs two refreshes)." cols={[
                  { label: 'Product', render: (r) => <div className="pi-wide-name"><div className="pi-name" title={r.name}>{r.name}</div></div> }, { label: 'Site', key: 'site_label' },
                  { label: 'Before', num: true, render: (r) => inr(r.before_price) }, { label: 'Now', num: true, render: (r) => inr(r.now_price) },
                  { label: 'Change', num: true, sortBy: (r) => r.change ?? null, render: (r) => (r.change == null ? '–' : <Badge tone={r.change < 0 ? 'bad' : 'good'}>{gapText(r.change)}</Badge>) },
                  { label: 'Seen', cls: 'nw', render: (r) => dt(r.fetched_at) }]} />
              </Card>
            )}
            <Chips value={group} onChange={setGroup} options={GROUPS} />
            <Card title={group === 'brand' ? 'By brand' : 'By category'} sub="price index: 100 = same as the cheapest competitor, above 100 = we are dearer (median of the products)">
              {group === 'brand' ? (
                <Table key="brand" id="prices-brand" scroll rows={d.by_brand} resetKey="brand" cols={[{ label: 'Brand', key: 'name' }, { label: 'Products', num: true, sortBy: 'products', render: (r) => num(r.products) },
                  { label: 'Price index', num: true, sortBy: 'index', render: (r) => <Badge tone={r.index > 101 ? 'bad' : r.index < 99 ? 'good' : ''}>{r.index}</Badge> },
                  { label: 'We are dearer', num: true, sortBy: 'dearer', render: (r) => num(r.dearer) }, { label: 'Our revenue', num: true, sortBy: 'revenue', render: (r) => inr(r.revenue) }]} />
              ) : (
                <Table key="category" id="prices-cat" rows={d.by_category} cols={[{ label: 'Category', key: 'name' }, { label: 'Products', num: true, render: (r) => num(r.products) },
                  { label: 'Price index', num: true, sortBy: 'index', render: (r) => <Badge tone={r.index > 101 ? 'bad' : r.index < 99 ? 'good' : ''}>{r.index}</Badge> },
                  { label: 'We are dearer', num: true, render: (r) => num(r.dearer) }]} />
              )}
            </Card>
          </>
        )
      }}
    </Loading>
  )
}
