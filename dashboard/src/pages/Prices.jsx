import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, useApi, usePersisted } from '../api'
import { Loading } from '../ui'
import Icon from '../components/Icon'
import Analysis from './prices/Analysis'
import Comparison from './prices/Comparison'
import History from './prices/History'
import Log from './prices/Log'
import Review from './prices/Review'
import Shoppers from './prices/Shoppers'
import StatusBar from './prices/StatusBar'
import { DEFAULT_OFFERS, OfferChecks, OneCtx, offersParam, SITES, outcomeLines } from './prices/common'
import './Prices.css'

/** Price intelligence: our catalogue against the live regular prices on Nykaa, Tira, Purplle and Myntra. Backend: mi/prices.py, mi/price_sites.py
 *  Parts in ./prices/: StatusBar, Comparison, History (pop-up), Analysis, Review, Log; common.jsx holds what they share. */

/** What a one-product refresh ended with, in view wherever the page is scrolled. Failures stay until closed. */
function Toast({ toast, onClose, onOpen }) {
  useEffect(() => {
    if (toast.bad) return undefined
    const t = setTimeout(onClose, 8000)
    return () => clearTimeout(t)
  }, [toast, onClose])
  return (
    <div className={`pi-toast${toast.bad ? ' bad' : ''}`} role={toast.bad ? 'alert' : 'status'}>
      <div>
        <b>{toast.title}</b>
        {toast.name && <div className="pi-sub">{toast.name}</div>}
        {toast.lines.map((l) => <div key={l.text} className={l.bad ? 'bad' : ''}>{l.text}</div>)}
        {toast.productId && <button type="button" className="pi-link" onClick={() => onOpen(toast.productId)}>View price history</button>}
      </div>
      <button type="button" className="pi-iconbtn" onClick={onClose} aria-label="Dismiss"><Icon name="close" size={14} /></button>
    </div>
  )
}

export default function Prices() {
  const [tab, setTab] = usePersisted('prices.tab', 'compare')
  const [search, setSearch] = usePersisted('prices.search', '')
  const [brand, setBrand] = usePersisted('prices.brand', '')
  const [pos, setPos] = usePersisted('prices.pos', '')
  const [active, setActive] = usePersisted('prices.active', false)
  const [check, setCheck] = usePersisted('prices.check', false)
  const [sort, setSort] = usePersisted('prices.sort', 'name')
  const [offers, setOffers] = usePersisted('prices.offers', DEFAULT_OFFERS)  // Roopsee discounts counted in our price: only NEW15 is on to begin with
  const filters = { search, setSearch, brand, setBrand, pos, setPos, active, setActive, check, setCheck, sort, setSort }
  const [reviewTarget, setReviewTarget] = useState(null)
  const [histId, setHistId] = useState(null)
  const closeHist = useCallback(() => setHistId(null), [])
  const [shopId, setShopId] = usePersisted('prices.shop.product', '')
  const [stRev, setStRev] = useState(0)   // the run's progress
  const [rev, setRev] = useState(0)       // the numbers (comparison, analysis, log)
  const st = useApi('/prices/status', { rev: stRev + rev }, { scoped: false })
  const offerKey = offersParam(offers)  // sent to every screen that shows our price
  const cmp = useApi('/prices/compare', { rev, offers: offerKey })
  const [rules, setRules] = useState(null)  // the discount rules, kept while the numbers reload so the check boxes stay put
  useEffect(() => { if (cmp.data?.offer_rules) setRules(cmp.data.offer_rules) }, [cmp.data])
  const products = useMemo(() => new Map((cmp.data?.rows || []).map((r) => [r.product_id, r])), [cmp.data])
  const job = st.data?.job
  const running = !!job?.running
  const [starting, setStarting] = useState(null)  // one product: the request is on its way
  const [waiting, setWaiting] = useState(null)    // one product: the run whose end we have not seen yet (it can end before we ask once)
  const [toast, setToast] = useState(null)
  const closeToast = useCallback(() => setToast(null), [])
  const refreshOne = async (productId) => {
    setStarting(productId)
    setToast(null)
    try {
      const started = await api('/prices/refresh', { method: 'POST', params: { product_id: productId } })
      setWaiting(started.run_id)
      setStRev((x) => x + 1)
    } catch (e) { setToast({ bad: true, title: 'Could not start the refresh', name: products.get(productId)?.name, lines: [{ text: e.message, bad: true }] }) }
    setStarting(null)
  }
  useEffect(() => {
    if (waiting == null || !job || job.running || job.run_id < waiting) return
    setWaiting(null)
    setRev((x) => x + 1)
    if (!job.product) return
    const lines = outcomeLines(job).map((l) => ({ text: `${l.label}: ${l.text}`, bad: l.bad }))
    if (job.error) lines.push({ text: job.error, bad: true })
    const bad = lines.some((l) => l.bad)
    setToast({ bad, title: bad ? 'Refreshed with problems' : 'Prices refreshed', name: job.product.name, productId: job.product.product_id, lines })
  }, [waiting, job])
  const quick = waiting != null || (running && !!job.product)
  const shared = !!st.data?.sharing?.enabled
  useEffect(() => {  // opening the tab: fetch what other computers added
    if (shared) api('/prices/sync', { method: 'POST' }).catch(() => {}).then(() => setRev((x) => x + 1))
  }, [shared])
  useEffect(() => {  // while a run is going: progress every 4 s (one product: 1.5 s)
    if (!running && !quick) return undefined
    const a = setInterval(() => setStRev((x) => x + 1), quick ? 1500 : 4000)
    return () => clearInterval(a)
  }, [running, quick])
  useEffect(() => {  // the numbers every 30 s as prices come in, and once more when the run ends
    if (!running) return undefined
    const b = setInterval(() => setRev((x) => x + 1), 30000)
    return () => { clearInterval(b); setRev((x) => x + 1) }
  }, [running])

  const jumped = useRef(false)  // the review list is showing what a link asked for, not filters you chose
  const openReview = (target) => {
    jumped.current = true
    setHistId(null)
    setReviewTarget({ ...target, at: Date.now() })
    setTab('review')
  }
  const openTab = (key) => {
    if (key === 'review' && jumped.current) {  // the tab itself opens the usual list again
      ['site', 'status', 'search'].forEach((k) => sessionStorage.removeItem(`mi:prices.review.${k}`))
      jumped.current = false
    }
    setReviewTarget(null)
    setTab(key)
  }
  const showPosition = (position) => {  // from the analysis: exactly those products, no other filter
    setSearch(''); setBrand(''); setActive(false); setCheck(false); setPos(position)
    setTab('compare')
  }
  const review = st.data ? SITES.reduce((n, [k]) => n + (st.data.sites[k]?.review || 0), 0) : 0
  const showShoppers = (id) => { setHistId(null); setShopId(id); sessionStorage.setItem('mi:prices.shop.view', JSON.stringify('graph')); sessionStorage.removeItem('mi:prices.shop.find'); setReviewTarget(null); setTab('shoppers') }
  const tabs = [['compare', 'Comparison'], ['analysis', 'Analysis'], ['shoppers', 'Price vs shoppers'], ['review', 'Review matches', review], ['log', 'Refresh log']]
  const hist = histId && products.get(histId)  // looked up each time, so the pop-up shows refreshed prices
  return (
    <OneCtx.Provider value={{ job, starting, refresh: refreshOne, disabled: !st.data || st.data.needs_pull || running || !!starting || waiting != null }}>
      <Loading state={st}>{(d) => <StatusBar st={d} onChange={() => setRev((x) => x + 1)} onReview={openReview} />}</Loading>
      {rules && ['compare', 'analysis', 'review'].includes(tab) && <div className="card pi-offerbox"><OfferChecks value={offers} onChange={setOffers} rules={rules} /></div>}
      <nav className="pi-tabs" aria-label="Price intelligence view">
        {tabs.map(([key, label, count]) => (
          <button type="button" key={key} className={tab === key ? 'on' : ''} aria-current={tab === key ? 'page' : undefined} onClick={() => openTab(key)}>
            {label}{count ? <span className="pi-count">{count}</span> : null}
          </button>
        ))}
      </nav>
      {tab === 'compare' && <Loading state={cmp}>{(d) => <Comparison rows={d.rows} filters={filters} onOpen={setHistId} onReview={openReview} />}</Loading>}
      {tab === 'analysis' && <Analysis rev={rev} offers={offerKey} onOpen={setHistId} onPosition={showPosition} />}
      {tab === 'review' && <Review key={reviewTarget?.at || 'review'} offers={offerKey} target={reviewTarget} shared={shared} products={products} onChange={() => setRev((x) => x + 1)} />}
      {tab === 'log' && <Log rev={rev} />}
      {tab === 'shoppers' && <Shoppers rev={rev} productId={shopId} setProductId={setShopId} />}
      {hist && <History product={hist} rules={rules} offers={offers} rev={rev} onClose={closeHist} onFix={openReview} onShoppers={showShoppers} />}
      {toast && <Toast toast={toast} onClose={closeToast} onOpen={(id) => { setToast(null); setHistId(id) }} />}
    </OneCtx.Provider>
  )
}
