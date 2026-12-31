import { useMemo } from 'react'
import { usePersisted } from '../../api'

export const POSITIONS = ['Primary', 'Secondary', 'Full list only']
export const GROUPS = ['Key actives', 'Soothers', 'Watch-outs', 'Base']
const EMPTY = { search: '', brand: '', category: '', type: '', skin: '', concern: '', group: '', position: '', contains: '', without: '' }

const distinct = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b))
const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

export const SECTIONS = ['Skincare', 'Makeup', 'Hair']

/** The page's data narrowed to one section: its products, the ingredients they use (counted again), and their gaps. */
export function inSection(data, section) {
  const products = data.products.filter((p) => p.section === section)
  const ids = new Set(products.map((p) => p.id))
  const ingredients = {}
  products.forEach((p) => Object.keys(p.ings).forEach((key) => {
    ingredients[key] ||= { ...data.ingredients[key], products: 0 }
    ingredients[key].products += 1
  }))
  const names = new Set(Object.values(ingredients).map((i) => i.name))
  return {
    ...data, products, ingredients,
    gaps: data.gaps.filter((g) => ids.has(g.product_id)),
    similar: data.similar.filter((x) => names.has(x.from) || names.has(x.into)),
  }
}

/** The products and ingredients left after the filters, with each ingredient's totals over those products. */
export function useSlice(data) {
  const [filters, setFilters] = usePersisted('ing.filters', EMPTY)
  const options = useMemo(() => ({
    brand: distinct(data.products.map((p) => p.brand)),
    category: distinct(data.products.map((p) => p.category)),
    type: distinct(data.products.map((p) => p.type)),
    skin: distinct(data.products.flatMap((p) => p.skin_types)),
    concern: distinct(data.products.flatMap((p) => p.concerns)),
    names: distinct(Object.values(data.ingredients).map((i) => i.name)),
  }), [data])

  const result = useMemo(() => {
    const keyOf = (name) => Object.keys(data.ingredients).find((k) => data.ingredients[k].name.toLowerCase() === name.trim().toLowerCase())
    const contains = filters.contains.trim() ? keyOf(filters.contains) : null
    const without = filters.without.trim() ? keyOf(filters.without) : null
    const products = data.products.filter((p) => (
      (!filters.brand || p.brand === filters.brand)
      && (!filters.category || p.category === filters.category)
      && (!filters.type || p.type === filters.type)
      && (!filters.skin || p.skin_types.includes(filters.skin))
      && (!filters.concern || p.concerns.includes(filters.concern))
      && (!contains || contains in p.ings)
      && (!without || (Object.keys(p.ings).length > 0 && !(without in p.ings)))
    ))
    const position = filters.position === '' ? null : Number(filters.position)
    const search = plain(filters.search)
    const totals = new Map()
    products.forEach((p) => {
      Object.entries(p.ings).forEach(([key, [pos]]) => {
        if (position !== null && pos !== position) return
        let t = totals.get(key)
        if (!t) {
          const i = data.ingredients[key]
          if ((filters.group && i.group !== filters.group) || (search && !plain(i.name).includes(search))) return
          t = { key, name: i.name, group: i.group, products: [], brands: new Set(), hero: 0, views: 0, carts: 0, units: 0 }
          totals.set(key, t)
        }
        t.products.push(p)
        t.brands.add(p.brand)
        if (pos === 0) t.hero += 1
        t.views += p.views
        t.carts += p.carts
        t.units += p.units
      })
    })
    const rows = [...totals.values()].map((t) => ({ ...t, count: t.products.length, brandCount: t.brands.size, share: t.products.length / (products.length || 1), cartRate: t.views ? t.carts / t.views : null }))
    rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    return { products, rows }
  }, [data, filters])

  const set = (key, value) => setFilters((current) => ({ ...EMPTY, ...current, [key]: value }))
  return { ...result, filters: { ...EMPTY, ...filters }, set, clear: () => setFilters(EMPTY), options }
}

export function FilterBar({ slice }) {
  const { filters, set, clear, options } = slice
  const select = (key, label, values) => (
    <label>{label}
      <select className="field" value={filters[key]} onChange={(e) => set(key, e.target.value)}>
        <option value="">All</option>
        {values.map((v) => (Array.isArray(v) ? <option key={v[0]} value={v[0]}>{v[1]}</option> : <option key={v}>{v}</option>))}
      </select>
    </label>
  )
  const input = (key, label, placeholder, list) => (
    <label>{label}
      <input className="field" type="search" list={list} value={filters[key]} placeholder={placeholder} onChange={(e) => set(key, e.target.value)} />
    </label>
  )
  return (
    <div className="ing-filters">
      {input('search', 'Ingredient name', 'e.g. ceramide')}
      {select('group', 'Role', GROUPS)}
      {select('position', 'Listed as', POSITIONS.map((p, i) => [String(i), p]))}
      {select('category', 'Category', options.category)}
      {select('type', 'Type', options.type)}
      {select('brand', 'Brand', options.brand)}
      {select('skin', 'Skin type', options.skin)}
      {select('concern', 'Concern', options.concern)}
      {input('contains', 'Products containing', 'Pick an ingredient', 'ing-names')}
      {input('without', 'Products without', 'Pick an ingredient', 'ing-names')}
      <datalist id="ing-names">{options.names.map((n) => <option key={n} value={n} />)}</datalist>
      {Object.values(filters).some(Boolean) && <button type="button" className="btn" onClick={clear}>Clear filters</button>}
    </div>
  )
}

export const Thumb = ({ src }) => <span className="ing-thumb">{src && <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" />}</span>

export function ProductLink({ p, openProduct, note }) {
  return (
    <button type="button" className="ing-product" onClick={() => openProduct(p.id)}>
      <Thumb src={p.image} />
      <span><strong>{p.name}</strong><span className="muted">{[p.brand, note].filter(Boolean).join(' · ')}</span></span>
    </button>
  )
}
