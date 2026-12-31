import { useMemo } from 'react'
import { useApi, usePersisted } from '../api'
import { Loading } from '../ui'
import Explorer from './ingredients/Explorer'
import Matrix from './ingredients/Matrix'
import ProductView from './ingredients/ProductView'
import Gaps from './ingredients/Gaps'
import Images from './ingredients/Images'
import { FilterBar, SECTIONS, inSection, useSlice } from './ingredients/model'
import './ingredients/Ingredients.css'

const TABS = [['explorer', 'Explorer'], ['matrix', 'Matrix'], ['product', 'Product view'], ['gaps', 'Gaps & conflicts'], ['images', 'Images & text']]

function Page({ data: everything }) {
  const [section, setSection] = usePersisted('ing.section', SECTIONS[0])
  const data = useMemo(() => inSection(everything, section), [everything, section])
  const [tab, setTab] = usePersisted('ing.tab', 'explorer')
  const [picked, setPicked] = usePersisted('ing.ingredient', null)
  const [product, setProduct] = usePersisted('ing.product', null)
  const slice = useSlice(data)
  const pickSection = (next) => {  // a brand or ingredient from one section would leave the other empty
    setSection(next)
    slice.clear()
    setPicked(null)
    setProduct(null)
  }
  const openProduct = (id) => { setProduct(id); setTab('product') }
  const openIngredient = (key) => { setPicked(key); setTab('explorer') }
  return (
    <>
      <div className="ing-sections" role="group" aria-label="Product section">
        {SECTIONS.map((s) => (
          <button type="button" key={s} className={section === s ? 'on' : ''} aria-pressed={section === s} onClick={() => pickSection(s)}>
            {s} <span>{everything.products.filter((p) => p.section === s).length}</span>
          </button>
        ))}
      </div>
      <div className="tabs ing-tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button type="button" role="tab" key={key} aria-selected={tab === key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {(tab === 'explorer' || tab === 'matrix') && <FilterBar slice={slice} />}
      {tab === 'explorer' && <Explorer data={data} slice={slice} picked={picked} setPicked={setPicked} openProduct={openProduct} />}
      {tab === 'matrix' && <Matrix data={data} slice={slice} openProduct={openProduct} openIngredient={openIngredient} />}
      {tab === 'product' && <ProductView data={data} productId={product} setProduct={setProduct} openIngredient={openIngredient} />}
      {tab === 'gaps' && <Gaps data={data} openProduct={openProduct} />}
      {tab === 'images' && <Images key={section} section={section} products={data.products} openProduct={openProduct} />}
    </>
  )
}

export default function Ingredients() {
  const state = useApi('/ingredients')
  return <Loading state={state}>{(data) => <Page data={data} />}</Loading>
}
