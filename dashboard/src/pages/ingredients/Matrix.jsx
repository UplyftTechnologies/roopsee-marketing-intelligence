import { useMemo } from 'react'
import { num, usePersisted } from '../../api'
import { Card, Chips, ExportBtn } from '../../ui'
import { ProductLink } from './model'

const ACROSS = [
  { value: 'category', label: 'Category', get: (p) => [p.category] },
  { value: 'type', label: 'Type', get: (p) => [p.type] },
  { value: 'brand', label: 'Brand', get: (p) => [p.brand] },
  { value: 'concern', label: 'Concern', get: (p) => p.concerns },
  { value: 'skin', label: 'Skin type', get: (p) => p.skin_types },
]
const SIZES = [{ value: 20, label: 'Top 20' }, { value: 40, label: 'Top 40' }, { value: 80, label: 'Top 80' }]
const SHOW = [{ value: 'count', label: 'Product count' }, { value: 'share', label: '% of the column' }]
const COLUMNS_KEPT = 16

export default function Matrix({ slice, openProduct, openIngredient }) {
  const [across, setAcross] = usePersisted('ing.matrix.across', 'category')
  const [size, setSize] = usePersisted('ing.matrix.size', 20)
  const [show, setShow] = usePersisted('ing.matrix.show', 'count')
  const [cell, setCell] = usePersisted('ing.matrix.cell', null)
  const get = (ACROSS.find((a) => a.value === across) || ACROSS[0]).get

  const { columns, rows, cells, most } = useMemo(() => {
    const totals = {}
    slice.products.forEach((p) => get(p).forEach((c) => { if (c) totals[c] = (totals[c] || 0) + 1 }))
    const columns = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, COLUMNS_KEPT)
    const rows = slice.rows.slice(0, size)
    const cells = {}
    let most = 0
    rows.forEach((r) => {
      r.products.forEach((p) => get(p).forEach((c) => { if (c) (cells[`${r.key}|${c}`] ||= []).push(p) }))
      columns.forEach(([c, total]) => {
        const n = cells[`${r.key}|${c}`]?.length || 0
        most = Math.max(most, show === 'share' ? n / total : n)
      })
    })
    return { columns, rows, cells, most }
  }, [slice.products, slice.rows, size, show, across]) // eslint-disable-line react-hooks/exhaustive-deps

  const open = cell && cells[`${cell.key}|${cell.column}`]
  const exportRows = rows.map((r) => ({ name: r.name, ...Object.fromEntries(columns.map(([c]) => [c, cells[`${r.key}|${c}`]?.length || 0])) }))
  return (
    <>
      <Card title={`Ingredient × ${ACROSS.find((a) => a.value === across)?.label.toLowerCase()}`}
        sub={`The most used ingredients among the filtered products. Darker = more. Up to ${COLUMNS_KEPT} columns. Click a cell for its products.`}
        right={<ExportBtn name="ingredient-matrix" rows={exportRows} fields={[['Ingredient', 'name'], ...columns.map(([c]) => [c, c])]} />}>
        <div className="ing-controls">
          <Chips options={ACROSS.map(({ value, label }) => ({ value, label }))} value={across} onChange={setAcross} />
          <Chips options={SIZES} value={size} onChange={setSize} />
          <Chips options={SHOW} value={show} onChange={setShow} />
        </div>
        {!rows.length ? <p className="muted">No ingredients match these filters.</p> : (
          <div className="ing-matrix">
            <table>
              <thead><tr><th scope="col">Ingredient</th>{columns.map(([c, total]) => <th scope="col" key={c}><span>{c}</span><small>{num(total)}</small></th>)}</tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <th scope="row"><button type="button" onClick={() => openIngredient(r.key)}>{r.name}</button></th>
                    {columns.map(([c, total]) => {
                      const n = cells[`${r.key}|${c}`]?.length || 0
                      const value = show === 'share' ? n / total : n
                      const heat = most ? Math.round((value / most) * 85) : 0
                      return (
                        <td key={c}>
                          <button type="button" disabled={!n} aria-label={`${r.name}, ${c}: ${n} products`} className={cell?.key === r.key && cell?.column === c ? 'on' : ''}
                            style={{ background: n ? `color-mix(in srgb, var(--accent) ${Math.max(8, heat)}%, transparent)` : undefined, color: heat > 55 ? '#fff' : undefined }}
                            onClick={() => setCell({ key: r.key, column: c })}>{n ? (show === 'share' ? `${Math.round(value * 100)}%` : n) : '·'}</button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {open && (
        <Card title={`${rows.find((r) => r.key === cell.key)?.name} · ${cell.column}`} sub={`${num(open.length)} products`}
          right={<button type="button" className="btn small" onClick={() => setCell(null)}>Close</button>}>
          <div className="ing-products">{open.map((p) => <ProductLink key={p.id} p={p} openProduct={openProduct} note={p.type} />)}</div>
        </Card>
      )}
    </>
  )
}
