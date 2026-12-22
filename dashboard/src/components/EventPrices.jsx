import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { tod, useApi, useFilters, usePersisted } from '../api'
import History from '../pages/prices/History'
import { DEFAULT_OFFERS, OneCtx } from '../pages/prices/common'
import '../pages/Prices.css'

const IDLE = { job: null, starting: null, refresh: () => {}, disabled: true }  // nothing can be refreshed from here

/** A visit's products: one opens straight away, several are listed to choose from first. Closing a product chosen from
 *  the list goes back to the list; closing the list closes everything. */
export function VisitPrices({ products, onClose }) {
  const single = products.length === 1
  const [chosen, setChosen] = useState(single ? products[0] : null)
  const [seen, setSeen] = useState(null)  // the product just looked at: the list comes back with it focused
  const back = useCallback(() => setChosen(null), [])
  useEffect(() => {  // Escape closes the list wherever the focus is (a click outside the product pop-up leaves it on the page)
    if (chosen) return undefined
    const key = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [chosen, onClose])
  if (chosen) return <EventPrices target={chosen} onClose={single ? onClose : back} />
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card modal" role="dialog" aria-modal="true" aria-label="Choose a product to compare">
        <div className="row-between" style={{ gap: 12, marginBottom: 8 }}><b>Compare the price of</b><button type="button" className="btn small" onClick={onClose}>Close</button></div>
        {products.map((p, i) => (
          <button key={p.product_id} type="button" className="pop-item" autoFocus={seen ? p.product_id === seen : i === 0} onClick={() => { setSeen(p.product_id); setChosen(p) }}>
            <span>{p.name}<span className="pi-sub">{p.did} · {tod(p.at)}</span></span>
          </button>
        ))}
      </div>
    </div>, document.body)
}

/** The price comparison pop-up of a product in a session event. Read-only; changes are made in Price intelligence. */
export default function EventPrices({ target, onClose }) {
  const f = useFilters()
  const [offers] = usePersisted('prices.offers', DEFAULT_OFFERS)  // starts with the ticks of Price intelligence
  const s = useApi('/prices/product', { product_id: target.product_id, at: target.at, price: target.price || undefined, price_source: target.price_source || undefined })
  const openPrices = (id) => {  // the comparison, searched to this product
    const set = (k, v) => sessionStorage.setItem(`mi:prices.${k}`, JSON.stringify(v))
    set('tab', 'compare'); set('search', id); set('brand', ''); set('pos', ''); set('active', false); set('check', false)
    onClose()
    f.go('prices')
  }
  const ready = s.data?.row?.product_id === target.product_id
  return createPortal(
    ready ? (
      <OneCtx.Provider value={IDLE}>
        <History product={s.data.row} rules={s.data.offer_rules} offers={offers} rev={0} onClose={onClose} then={s.data.then} readOnly onOpenPrices={openPrices} />  {/* the discounts change today's price, not the one recorded at the event */}
      </OneCtx.Provider>
    ) : (
      <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div className="card modal" role="dialog" aria-modal="true" aria-label="Price comparison">
          {s.error ? <div className="banner err">Could not load the prices. {s.error}</div> : <div className="muted">Loading prices…</div>}
          <button type="button" className="btn small" style={{ marginTop: 10 }} onClick={onClose}>Close</button>
        </div>
      </div>
    ), document.body)
}
