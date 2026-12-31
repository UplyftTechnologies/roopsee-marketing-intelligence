import { useState } from 'react'
import { api, num, useFilters, usePersisted } from '../../api'
import { Card, Chips, ExportBtn, Table } from '../../ui'
import { ProductLink } from './model'

export default function Gaps({ data, openProduct }) {
  const { bump } = useFilters()
  const [kind, setKind] = usePersisted('ing.gap', '')
  const [error, setError] = useState('')
  const byId = Object.fromEntries(data.products.map((p) => [p.id, p]))
  const counts = {}
  data.gaps.forEach((g) => { counts[g.kind] = (counts[g.kind] || 0) + 1 })
  const rows = data.gaps.filter((g) => !kind || g.kind === kind).map((g) => ({ ...g, name: byId[g.product_id]?.name, brand: byId[g.product_id]?.brand, views: byId[g.product_id]?.views || 0 }))
    .sort((a, b) => b.views - a.views)
  const change = async (run) => {
    setError('')
    try { await run(); bump() } catch (e) { setError(e.message) }
  }
  const merge = (source, into) => change(() => api('/ingredients/merge', { method: 'POST', body: { source, into } }))
  return (
    <>
      {error && <div className="banner err" role="alert">{error}</div>}
      <Card title={`${num(rows.length)} things to check`} sub="Most viewed products first. These are automatic checks of the product data, so confirm each against the pack before changing anything."
        right={<ExportBtn name="ingredient-gaps" rows={rows} fields={[['Check', 'kind'], ['Product', 'name'], ['Brand', 'brand'], ['Detail', 'detail'], ['Views', 'views'], ['Product ID', 'product_id']]} />}>
        <Chips options={[{ value: '', label: `All ${data.gaps.length}` }, ...Object.entries(counts).map(([value, n]) => ({ value, label: `${value} ${n}` }))]} value={kind} onChange={setKind} />
        <Table id="ingredient-gaps" scroll rows={rows} rowId={(r) => `${r.kind}|${r.product_id}`} empty="Nothing to check."
          cols={[
            { label: 'Product', key: 'name', render: (r) => byId[r.product_id] && <ProductLink p={byId[r.product_id]} openProduct={openProduct} /> },
            { label: 'Check', key: 'kind' },
            { label: 'Detail', key: 'detail' },
            { label: 'Views', key: 'views', num: true },
          ]} />
      </Card>
      <Card title={`${num(data.similar.length)} names that may be the same ingredient`} sub="Merging changes only this dashboard, not the product sheet. It can be undone below.">
        <Table id="ingredient-similar" scroll rows={data.similar} rowId={(r) => `${r.from}|${r.into}`} empty="No likely duplicates."
          cols={[
            { label: 'Name', key: 'from' }, { label: 'Products', key: 'from_products', num: true },
            { label: 'Looks like', key: 'into' }, { label: 'Products ', key: 'into_products', num: true },
            { label: '', key: 'merge', render: (r) => <button type="button" className="btn small" onClick={() => merge(r.from, r.into)}>Merge</button> },
          ]} />
      </Card>
      {data.merges.length > 0 && (
        <Card title={`${num(data.merges.length)} merges you made`}>
          <div className="chip-row">
            {data.merges.map((m) => <button type="button" key={m.key} className="chip" title="Undo this merge"
              onClick={() => change(() => api('/ingredients/merge', { method: 'DELETE', params: { key: m.key } }))}>{m.raw} → {m.name} ×</button>)}
          </div>
        </Card>
      )}
    </>
  )
}
