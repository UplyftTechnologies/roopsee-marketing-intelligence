import { useApi, usePersisted } from '../api'
import { Loading } from '../ui'
import Explorer from './ingredients/Explorer'
import Matrix from './ingredients/Matrix'
import ProductView from './ingredients/ProductView'
import Gaps from './ingredients/Gaps'
import Images from './ingredients/Images'
import { FilterBar, useSlice } from './ingredients/model'
import './ingredients/Ingredients.css'

const TABS = [['explorer', 'Explorer'], ['matrix', 'Matrix'], ['product', 'Product view'], ['gaps', 'Gaps & conflicts'], ['images', 'Images & text']]

function Page({ data }) {
  const [tab, setTab] = usePersisted('ing.tab', 'explorer')
  const [picked, setPicked] = usePersisted('ing.ingredient', null)
  const [product, setProduct] = usePersisted('ing.product', null)
  const slice = useSlice(data)
  const openProduct = (id) => { setProduct(id); setTab('product') }
  const openIngredient = (key) => { setPicked(key); setTab('explorer') }
  return (
    <>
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
      {tab === 'images' && <Images openProduct={openProduct} />}
    </>
  )
}

export default function Ingredients() {
  const state = useApi('/ingredients')
  return <Loading state={state}>{(data) => <Page data={data} />}</Loading>
}
