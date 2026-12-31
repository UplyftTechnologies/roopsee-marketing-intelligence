import { useMemo, useState } from 'react'
import { api, num, pct, useFilters } from '../../api'
import { Card, ExportBtn, Table } from '../../ui'
import { POSITIONS, ProductLink } from './model'

const COLUMNS = [
  { label: 'Ingredient', key: 'name', render: (r) => <strong>{r.name}</strong> },
  { label: 'Role', key: 'group', render: (r) => <span className={`ing-role ${r.group.toLowerCase().replace(/\W/g, '')}`}>{r.group}</span> },
  { label: 'Products', key: 'count', num: true },
  { label: 'Share', key: 'share', num: true, render: (r) => pct(r.share) },
  { label: 'Brands', key: 'brandCount', num: true },
  { label: 'As primary', key: 'hero', num: true },
  { label: 'Product views', key: 'views', num: true, render: (r) => num(r.views) },
  { label: 'Add to carts', key: 'carts', num: true, render: (r) => num(r.carts) },
  { label: 'Cart rate', key: 'cartRate', num: true, render: (r) => pct(r.cartRate) },
  { label: 'Units sold', key: 'units', num: true, render: (r) => num(r.units) },
]
const EXPORT = [['Ingredient', 'name'], ['Role', 'group'], ['Products', 'count'], ['Brands', 'brandCount'], ['As primary', 'hero'],
  ['Product views', 'views'], ['Add to carts', 'carts'], ['Units sold', 'units'], ['Product names', (r) => r.products.map((p) => p.name).join(' | ')]]

function Detail({ data, slice, row, setPicked, openProduct }) {
  const { bump } = useFilters()
  const [into, setInto] = useState('')
  const [error, setError] = useState('')
  const info = data.ingredients[row.key]
  const together = useMemo(() => {
    const counts = {}
    row.products.forEach((p) => Object.keys(p.ings).forEach((k) => { if (k !== row.key) counts[k] = (counts[k] || 0) + 1 }))
    return Object.entries(counts).filter(([k]) => data.ingredients[k].group !== 'Base').sort((a, b) => b[1] - a[1]).slice(0, 14)
  }, [data, row])
  const brands = useMemo(() => {
    const counts = {}
    row.products.forEach((p) => { counts[p.brand] = (counts[p.brand] || 0) + 1 })
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12)
  }, [row])
  const merge = async () => {
    setError('')
    try {
      await api('/ingredients/merge', { method: 'POST', body: { source: row.name, into } })
      setPicked(null)
      bump()
    } catch (e) { setError(e.message) }
  }
  return (
    <Card title={row.name} sub={`${info.group} · in ${num(row.count)} of the filtered products, ${num(row.brandCount)} brands`}
      right={<button type="button" className="btn small" onClick={() => setPicked(null)}>Close</button>}>
      {info.role && <p className="ing-note">{info.role}</p>}
      <h4>Often together with</h4>
      <div className="chip-row">
        {together.map(([k, n]) => <button type="button" key={k} className="chip" onClick={() => setPicked(k)}>{data.ingredients[k].name} <span className="muted">{n}</span></button>)}
      </div>
      <h4>Brands</h4>
      <div className="chip-row">
        {brands.map(([b, n]) => <button type="button" key={b} className={`chip ${slice.filters.brand === b ? 'on' : ''}`} onClick={() => slice.set('brand', slice.filters.brand === b ? '' : b)}>{b} <span className="muted">{n}</span></button>)}
      </div>
      <h4>Products</h4>
      <div className="ing-products">
        {[...row.products].sort((a, b) => a.ings[row.key][0] - b.ings[row.key][0] || b.views - a.views).map((p) => {
          const [pos, percent] = p.ings[row.key]
          return <ProductLink key={p.id} p={p} openProduct={openProduct} note={[POSITIONS[pos], percent, `${num(p.views)} views`].filter(Boolean).join(' · ')} />
        })}
      </div>
      <details className="ing-merge">
        <summary>Same ingredient under another name? Merge it</summary>
        <div className="chip-row">
          <span>Treat “{row.name}” as</span>
          <input className="field" list="ing-names" value={into} onChange={(e) => setInto(e.target.value)} placeholder="Name to keep" />
          <button type="button" className="btn" disabled={!into.trim()} onClick={merge}>Merge</button>
        </div>
        {error && <div className="banner err" role="alert">{error}</div>}
      </details>
    </Card>
  )
}

export default function Explorer({ data, slice, picked, setPicked, openProduct }) {
  const row = slice.rows.find((r) => r.key === picked)
  return (
    <div className={`ing-split ${row ? 'open' : ''}`}>
      <Card title={`${num(slice.rows.length)} ingredients in ${num(slice.products.length)} products`}
        sub="Click an ingredient for its products. Views, carts and units are for the dates picked at the top, added up over the products containing it."
        right={<ExportBtn name="ingredients" rows={slice.rows} fields={EXPORT} />}>
        <Table id="ingredients" scroll pinFirst cols={COLUMNS} rows={slice.rows} onRow={(r) => setPicked(r.key)}
          rowClass={(r) => (r.key === picked ? 'ing-on' : '')} empty="No ingredients match these filters." />
      </Card>
      {row && <Detail key={row.key} data={data} slice={slice} row={row} setPicked={setPicked} openProduct={openProduct} />}
      {picked && !row && <div className="banner">{data.ingredients[picked]?.name || 'That ingredient'} is not in the filtered products. <button type="button" className="btn small" onClick={slice.clear}>Clear filters</button></div>}
    </div>
  )
}
