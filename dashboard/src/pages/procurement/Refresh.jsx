import { createContext, useContext } from 'react'
import Icon from '../../components/Icon'

/** The refresh button of one product. It reads the run from context, so it keeps up even inside table rows that are not drawn again. */
export const RunCtx = createContext({ running: false, product: null, refresh: () => {} })

export default function RefreshProduct({ r }) {
  const { running, product, refresh } = useContext(RunCtx)
  const mine = running && product === r.product_id
  return (
    <button type="button" className={`pi-iconbtn pi-refresh no-copy${mine ? ' busy' : ''}`} disabled={running} onClick={() => refresh(r)}
      aria-label={`${mine ? 'Refreshing' : 'Refresh'} prices of ${r.name}`} title={running && !mine ? 'Wait for the current refresh to finish' : "Read this product's price on each shop now"}>
      <Icon name="refresh" size={16} />
    </button>
  )
}
