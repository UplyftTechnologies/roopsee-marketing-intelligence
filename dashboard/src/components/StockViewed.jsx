import { dt, num, useApi } from '../api'
import { Badge, Card, Chips, ExportBtn, Loading, Table } from '../ui'

// every product here was out of stock when it was viewed, so stock held today means it has been restocked since
const stockText = (r) => (r.stock_now == null ? 'Not tracked' : r.stock_now > 0 ? `Restocked (${r.stock_now} left)` : 'Out of stock')
const isStillOut = (r) => r.stock_now === 0
const FIELDS = [['Product', 'name'], ['Brand', 'brand'], ['Times viewed', 'views'], ['Visits', 'visits'], ['People', 'people'], ['Saw it 2+ times', 'repeat_people'],
  ['Reachable by phone', 'with_phone'], ['Bought later', 'bought_later'], ['Last viewed', 'last_viewed'], ['Stock now', stockText]]

/** The Products side of the "Out of stock viewed" quick view: one row per product, over the visits the Sessions filters match. */
export default function StockViewed({ params, onPick, stillOut, onStillOut }) {
  const s = useApi('/sessions/stock-products', params)
  return (
    <Loading state={s}>
      {({ rows: all }) => {
        const out = all.filter(isStillOut)
        const rows = stillOut ? out : all
        return (
        <Card title={stillOut ? `${num(rows.length)} viewed ${rows.length === 1 ? 'product' : 'products'} still out of stock` : `${num(rows.length)} ${rows.length === 1 ? 'product' : 'products'} viewed while out of stock`} sub="click a row for the visits behind it · click a column title to sort · follows the dates and filters above"
          right={<ExportBtn name="out-of-stock-viewed" rows={rows} fields={FIELDS} />}>
          <Chips value={stillOut ? 'out' : 'all'} onChange={(v) => onStillOut(v === 'out')} options={[{ value: 'all', label: `All viewed (${num(all.length)})` }, { value: 'out', label: `Still out of stock only (${num(out.length)})` }]} />
          <Table scroll rows={rows} onRow={(r) => onPick(r.name)} empty={stillOut && all.length ? 'Every product viewed here has been restocked, or is not tracked in the inventory.' : 'No out-of-stock product was viewed in the visits these filters match.'} cols={[
            { label: 'Product', sortBy: 'name', render: (r) => (
              <div style={{ maxWidth: 340 }}>
                <div className="trunc" title={r.name}>{r.name}</div>
                {r.brand && <div className="muted" style={{ fontSize: 11.5 }}>{r.brand}</div>}
              </div>
            ) },
            { label: 'Times viewed', num: true, sortBy: 'views', render: (r) => num(r.views) },
            { label: 'Visits', num: true, sortBy: 'visits', render: (r) => num(r.visits) },
            { label: 'People', num: true, sortBy: 'people', render: (r) => num(r.people) },
            { label: 'Saw it 2+ times', num: true, sortBy: 'repeat_people', render: (r) => num(r.repeat_people) },
            { label: 'Reachable by phone', num: true, sortBy: 'with_phone', render: (r) => num(r.with_phone) },
            { label: 'Bought later', num: true, sortBy: 'bought_later', render: (r) => num(r.bought_later) },
            { label: 'Last viewed', cls: 'nw', sortBy: 'last_viewed', render: (r) => dt(r.last_viewed) },
            { label: 'Stock now', cls: 'nw', sortBy: (r) => r.stock_now, render: (r) => (r.stock_now == null
              ? <span className="muted" title="This product is not in the inventory">Not tracked</span>
              : <Badge tone={r.stock_now > 0 ? 'good' : 'bad'}>{stockText(r)}</Badge>) },
          ]} />
        </Card>
        )
      }}
    </Loading>
  )
}
