import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { DEVICE_OPTIONS, FilterCtx, SALES_OPTIONS, api, decodeShare, encodeShare, num } from './api'
import UpdateButton from './components/UpdateButton'
import Icon from './components/Icon'
import Popover from './components/Popover'
import DatePicker from './components/DatePicker'

// pages load on demand, so the first screen downloads only what it needs
const Home = lazy(() => import('./pages/Home'))
const Overview = lazy(() => import('./pages/Overview'))
const PainPoints = lazy(() => import('./pages/PainPoints'))
const Journeys = lazy(() => import('./pages/Journeys'))
const Funnel = lazy(() => import('./pages/Funnel'))
const ShopperFlow = lazy(() => import('./pages/ShopperFlow'))
const Campaigns = lazy(() => import('./pages/Campaigns'))
const Cohorts = lazy(() => import('./pages/Cohorts'))
const Sessions = lazy(() => import('./pages/Sessions'))
const Deeper = lazy(() => import('./pages/Deeper'))
const MapPage = lazy(() => import('./pages/MapPage'))
const SpeedPage = lazy(() => import('./pages/SpeedPage'))
const Products = lazy(() => import('./pages/Products'))
const Prices = lazy(() => import('./pages/Prices'))
const Procurement = lazy(() => import('./pages/Procurement'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Gmc = lazy(() => import('./pages/Gmc'))
const RealTime = lazy(() => import('./pages/RealTime'))
const Events = lazy(() => import('./pages/Events'))
const Logins = lazy(() => import('./pages/Logins'))
const Chats = lazy(() => import('./pages/Chats'))
const Users = lazy(() => import('./pages/Users'))
const Exclusions = lazy(() => import('./pages/Exclusions'))
const DataPage = lazy(() => import('./pages/Data'))
const Basket = lazy(() => import('./pages/Basket'))
const Loyalty = lazy(() => import('./pages/Loyalty'))
const Audiences = lazy(() => import('./pages/Audiences'))
const Person = lazy(() => import('./pages/Person'))
const SessionPage = lazy(() => import('./pages/SessionPage'))
const Searches = lazy(() => import('./pages/Searches'))
const Orders = lazy(() => import('./pages/Orders'))
const OrderPage = lazy(() => import('./pages/OrderPage'))
const MetaAds = lazy(() => import('./pages/MetaAds'))
const Dictionary = lazy(() => import('./pages/Dictionary'))
const Ingredients = lazy(() => import('./pages/Ingredients'))

// [key, label, icon, one-line description (tooltip + page subtitle), component, group]
const NAV = [
  ['realtime', 'Real Time', 'pulse', "Live sessions from today's events", RealTime, ''],
  ['home', 'Home', 'home', 'What matters right now', Home, ''],
  ['performance', 'Performance', 'chart', 'Traffic, orders and trends over time', Overview, ''],
  ['campaigns', 'Campaigns', 'megaphone', 'Which ads and sources are working', Campaigns, 'Marketing'],
  ['meta', 'Meta Ads', 'trend', 'Where ads were shown, and spend joined to your orders', MetaAds, 'Marketing'],
  ['deeper', 'Ads & landing pages', 'image', 'What shoppers do after arriving from an ad', Deeper, 'Marketing'],
  ['map', 'Map', 'map', 'Orders, product views and searches by place', MapPage, 'Marketing'],
  ['sessions', 'Sessions', 'list', 'Visits and their event timelines', Sessions, 'Customers'],
  ['users', 'Users', 'users', 'People and where they are in the journey', Users, 'Customers'],
  ['events', 'Events', 'pulse', 'Tracked events and their recorded fields', Events, 'Customers'],
  ['audiences', 'Audiences', 'target', 'Find audiences to reach', Audiences, 'Customers'],
  ['cohorts', 'Cohorts & geo', 'globe', 'Who your customers are and where they are from', Cohorts, 'Customers'],
  ['logins', 'Logins', 'login', 'Login activity and account sign-ups', Logins, 'Customers'],
  ['chats', 'Roop chats', 'chat', 'What shoppers ask Roop', Chats, 'Customers'],
  ['searches', 'Searches', 'search', 'What shoppers searched for and what they found', Searches, 'Customers'],
  ['orders', 'Orders', 'receipt', 'Orders, payments and delivery', Orders, 'Orders and Funnels'],
  ['funnel', 'Funnel & checkout', 'funnel', 'Where shoppers drop off', Funnel, 'Orders and Funnels'],
  ['flow', 'Shopper flow', 'split', 'What shoppers do between the purchase steps', ShopperFlow, 'Orders and Funnels'],
  ['journeys', 'Journeys', 'route', 'Shopper journeys across purchase, login, quiz and support', Journeys, 'Orders and Funnels'],
  ['basket', 'Basket & AOV', 'basket', 'What people buy and how to raise order value', Basket, 'Orders and Funnels'],
  ['loyalty', 'Retention & LTV', 'loop', 'Who comes back and what they are worth', Loyalty, 'Orders and Funnels'],
  ['products', 'Products', 'tag', 'Roopsee catalog and offer prices', Products, 'Catalog & pricing'],
  ['ingredients', 'Ingredient Intelligence', 'drop', 'Ingredients, product page chips and picture checks', Ingredients, 'Catalog & pricing'],
  ['prices', 'Price intelligence', 'trend', 'Compare Roopsee with Nykaa, Tira, Purplle and Myntra', Prices, 'Catalog & pricing'],
  ['procurement', 'Procurement', 'tag', 'Where to source each product for less', Procurement, 'Catalog & pricing'],
  ['inventory', 'Inventory', 'box', 'Stock on hand, batches with expiry, purchases and sales', Inventory, 'Catalog & pricing'],
  ['gmc', 'Merchant Center', 'basket', 'Google clicks, price comparison and product status', Gmc, 'Catalog & pricing'],
  ['painpoints', 'Pain points', 'alert', 'Where shoppers encountered problems', PainPoints, 'Diagnostics'],
  ['speed', 'Page speed', 'gauge', 'Slow and broken visits', SpeedPage, 'Diagnostics'],
  ['exclusions', 'Exclusions', 'ban', 'Remove internal, test and bot traffic', Exclusions, 'Admin'],
  ['data', 'Data & ETL', 'database', 'Refresh data, tracking health', DataPage, 'Admin'],
  ['dictionary', 'Data dictionary', 'book', 'How every number is worked out', Dictionary, 'Admin'],
]
// Detail pages: not in the menu, reached by clicking a person or a session
const EXTRA = [
  ['person', 'Person', 'users', 'Everything about one person', Person, 'Users'],
  ['session', 'Session', 'list', 'Everything about one session', SessionPage, 'Sessions'],
  ['order', 'Order', 'receipt', 'Everything about one order', OrderPage, 'Orders'],
]
const DETAIL_TABS = { person: 'users', session: 'sessions', order: 'orders' }
const FOLDABLE_GROUPS = { Diagnostics: 'gauge', 'Catalog & pricing': 'tag', 'Orders and Funnels': 'receipt', Admin: 'sliders' }
const routeLabel = (key) => [...NAV, ...EXTRA].find(([route]) => route === key)?.[1] || key
function parseHash() {
  const [path, query = ''] = location.hash.slice(1).split('?')
  const [a, ...rest] = path.split('/')
  if (DETAIL_TABS[a] && rest.length) {
    try { return { tab: a, prefill: { key: decodeURIComponent(rest.join('/')) } } }
    catch { return { tab: DETAIL_TABS[a], prefill: {} } }
  }
  const share = decodeShare(new URLSearchParams(query).get('s'))  // a shared link carries the dates and filters
  return { tab: NAV.some((n) => n[0] === a) ? a : 'home', prefill: share ? { share } : {} }
}
const iso = (d) => d.toISOString().slice(0, 10)
const shift = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const calendarMonths = () => {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth()
  const today = `${year}-${String(month + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const start = iso(new Date(Date.UTC(year, month, 1)))
  const previousStart = iso(new Date(Date.UTC(year, month - 1, 1)))
  return [['This month', start, today], ['Last month', previousStart, shift(start, -1)]]
}
const fmt = (s) => (s ? new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '')
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1

export default function App() {
  const [init] = useState(parseHash)
  const [tab, setTab] = useState(init.tab)
  const [openGroups, setOpenGroups] = useState(() => {
    const group = NAV.find(([key]) => key === init.tab)?.[5]
    return group && FOLDABLE_GROUPS[group] ? { [group]: true } : {}
  })
  useEffect(() => {
    const group = NAV.find(([key]) => key === tab)?.[5]
    if (group && FOLDABLE_GROUPS[group]) setOpenGroups((current) => ({ ...current, [group]: true }))
  }, [tab])
  const [prefill, setPrefill] = useState(init.prefill)
  const lastHash = useRef('')
  const [navKey, setNavKey] = useState(0)
  const [meta, setMeta] = useState(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [hideInternal, setHideInternal] = useState(init.prefill.share?.hide ?? true)
  const [compare, setCompare] = useState(false)
  const [deviceType, setDeviceType] = useState(() => init.prefill.share?.device ?? (() => { try { return sessionStorage.getItem('mi:device') || '' } catch { return '' } })())
  useEffect(() => { try { sessionStorage.setItem('mi:device', deviceType) } catch { /* ignore */ } }, [deviceType])
  const [salesBasis, setSalesBasis] = useState(() => init.prefill.share?.sales ?? (() => { try { return sessionStorage.getItem('mi:sales') || '' } catch { return '' } })())
  useEffect(() => { try { sessionStorage.setItem('mi:sales', salesBasis) } catch { /* ignore */ } }, [salesBasis])
  const [tick, setTick] = useState(0)
  const [hideUpgrade, setHideUpgrade] = useState(false)
  const [theme, setTheme] = useState(() => { const q = new URLSearchParams(location.search).get('theme'); return ['light', 'dark', 'auto'].includes(q) ? q : localStorage.getItem('theme') || 'light' })
  const [collapsed, setCollapsed] = useState(() => { const q = new URLSearchParams(location.search).get('rail'); return q ? q === '1' : localStorage.getItem('rail') === '1' })
  const [menu, setMenu] = useState(false)
  const inited = useRef(false)
  const topbarRef = useRef(null)
  const mainRef = useRef(null)
  const menuButtonRef = useRef(null)
  const railRef = useRef(null)
  const detailOrigin = useRef(null)
  const restoreScroll = useRef(0)
  useEffect(() => {  // the sticky bar can wrap on small screens; tables pin their headings just below it
    const el = topbarRef.current
    if (!el) return undefined
    const set = () => document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`)
    set()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(set) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  const go = (key, pre = {}, scroll = 0) => {
    if (DETAIL_TABS[key] && !DETAIL_TABS[tab]) detailOrigin.current = { tab, scroll: window.scrollY }
    if (!DETAIL_TABS[key]) detailOrigin.current = null
    restoreScroll.current = scroll
    setPrefill(pre)
    setTab(key)
    setNavKey((k) => k + 1)
    setMenu(false)
    if (!scroll) window.scrollTo(0, 0)
  }
  const backTab = DETAIL_TABS[tab] && (detailOrigin.current?.tab || DETAIL_TABS[tab])
  const back = () => go(backTab, {}, detailOrigin.current?.scroll || 0)
  useEffect(() => {
    const top = restoreScroll.current
    const main = mainRef.current
    restoreScroll.current = 0
    if (!top || !main) return undefined
    const scrollBack = () => {
      if (document.documentElement.scrollHeight - window.innerHeight < top) return
      window.scrollTo(0, top)
      observer.disconnect()
    }
    const observer = new ResizeObserver(scrollBack)
    observer.observe(main)
    const timeout = setTimeout(() => { observer.disconnect(); if (window.scrollY === 0) window.scrollTo(0, top) }, 5000)
    return () => { observer.disconnect(); clearTimeout(timeout) }
  }, [navKey])
  useEffect(() => {
    if (!menu) return undefined
    const rail = railRef.current
    const activeItem = rail?.querySelector('[aria-current="page"]') || rail?.querySelector('.rail-item')
    activeItem?.focus()
    const onEscape = (event) => {
      if (event.key !== 'Escape') return
      setMenu(false)
      menuButtonRef.current?.focus()
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [menu])
  useEffect(() => {
    const hash = DETAIL_TABS[tab] && prefill.key ? `${tab}/${encodeURIComponent(prefill.key)}`
      : prefill.share ? `${tab}?s=${encodeShare(prefill.share)}` : tab
    lastHash.current = hash
    if (location.hash.slice(1) !== hash) location.hash = hash
  }, [tab, prefill])
  useEffect(() => {
    const onHash = () => {
      if (location.hash.slice(1) === lastHash.current) return
      const n = parseHash()
      if (!DETAIL_TABS[n.tab]) detailOrigin.current = null
      if (n.prefill.share) {
        const shared = n.prefill.share
        if ('from' in shared) { setFrom(shared.from || ''); setTo(shared.to || '') }
        setHideInternal(shared.hide ?? true)
        setDeviceType(shared.device || '')
        setSalesBasis(shared.sales || '')
      }
      setPrefill(n.prefill); setTab(n.tab); setNavKey((k) => k + 1)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  useEffect(() => {
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', theme)
    try { localStorage.setItem('theme', theme) } catch { /* ignore */ }
  }, [theme])
  useEffect(() => { try { localStorage.setItem('rail', collapsed ? '1' : '0') } catch { /* ignore */ } }, [collapsed])

  const loadMeta = () => api('/meta').then(setMeta).catch(() => {})
  useEffect(() => { loadMeta() }, [tick])
  const [clock, setClock] = useState(Date.now())
  const [doneMsg, setDoneMsg] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [startingRefresh, setStartingRefresh] = useState(false)
  const startN = useRef(null)
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 60000); return () => clearInterval(t) }, [])
  useEffect(() => {
    if (!meta?.job?.running) return undefined
    if (startN.current === null) startN.current = meta.raw_events?.n ?? 0
    const t = setInterval(async () => {
      const j = await api('/jobs').catch(() => null)
      if (!j) return
      if (!j.running) {
        clearInterval(t)
        const m = await api('/meta').catch(() => null)
        if (m) {
          setMeta(m)
          const added = (m.raw_events?.n ?? 0) - (startN.current ?? 0)
          if (!j.error) { setDoneMsg(added > 0 ? `Updated: ${added.toLocaleString('en-IN')} new events` : 'Updated: no new events'); setTimeout(() => setDoneMsg(''), 12000) }
        }
        startN.current = null
        setTick((x) => x + 1)
      } else setMeta((m) => ({ ...m, job: j }))
    }, 1500)
    return () => clearInterval(t)
  }, [meta?.job?.running])
  const lastEvent = meta?.raw_events?.last ? new Date(meta.raw_events.last) : null
  const ageH = lastEvent ? (clock - lastEvent.getTime()) / 36e5 : null
  const ageText = ageH == null ? '' : ageH < 1 ? `${Math.max(1, Math.round(ageH * 60))} min ago` : ageH < 48 ? `${Math.round(ageH)} h ago` : `${Math.round(ageH / 24)} days ago`
  const freshTone = ageH == null ? '' : ageH <= 6 ? 'good' : ageH <= 24 ? 'warn' : 'bad'

  const first = meta?.range?.first
  const last = meta?.range?.last
  useEffect(() => {
    if (!last || inited.current) return
    inited.current = true
    const sh = init.prefill.share
    if (sh && 'from' in sh) { setFrom(sh.from || ''); setTo(sh.to || '') } else { setTo(last); setFrom(shift(last, -29)) }
  }, [last])

  const presets = last ? [
    ['Today', last, last], ['Yesterday', shift(last, -1), shift(last, -1)], ['Last 7 days', shift(last, -6), last],
    ['Last 30 days', shift(last, -29), last], ...calendarMonths(), ['All time', '', ''],
  ] : []
  const active = presets.find(([, f, t]) => f === from && t === to)?.[0]
  const rangeText = from && to ? (from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`) : first ? `${fmt(first)} – ${fmt(last)}` : 'All time'
  const canCompare = !!(from && to)
  const reportCompare = tab !== 'searches' && compare && canCompare
  const prevText = canCompare ? `${fmt(shift(from, -daysBetween(from, to)))} – ${fmt(shift(from, -1))}` : null
  const cur = [...NAV, ...EXTRA].find((n) => n[0] === tab) || NAV.find(([key]) => key === 'home')
  const railActive = tab === 'person' ? 'users' : tab === 'session' ? 'sessions' : tab === 'order' ? 'orders' : tab
  const Page = cur[4]
  const isCatalog = tab === 'products' || tab === 'inventory'  // pages about the shop's own data, not site traffic: no dates, device or traffic filters
  const showEventFreshness = !isCatalog && tab !== 'prices' && tab !== 'procurement' && tab !== 'realtime' && tab !== 'gmc' && tab !== 'ingredients'
  const dateless = tab === 'loyalty' || tab === 'audiences'
  // pages built on people or campaigns (not on visits) cannot be narrowed by device
  // the pages that show revenue and orders can count only paid sales
  const salesApplies = ['home', 'performance', 'orders', 'basket', 'funnel', 'flow'].includes(tab)
  const deviceApplies = !isCatalog && !['ingredients', 'campaigns', 'cohorts', 'users', 'audiences', 'loyalty', 'realtime', 'meta', 'gmc', 'exclusions', 'data', 'dictionary', 'person'].includes(tab)
  const noDates = isCatalog || dateless || ['realtime', 'exclusions', 'data', 'dictionary', 'person', 'session', 'order'].includes(tab)
  const job = meta?.job
  const c = meta?.counts
  const tc = meta?.tracking_change
  useEffect(() => { try { setHideUpgrade(!!tc && localStorage.getItem('mi:hide-upgrade') === tc) } catch { /* ignore */ } }, [tc])
  const prevStart = canCompare ? shift(from, -daysBetween(from, to)) : null
  const crossesUpgrade = !noDates && tc && ((from ? from < tc : first && first < tc) || (reportCompare && prevStart && prevStart < tc))
  const upgradeText = tc ? `Tracking was upgraded on ${fmt(tc)}. Session counts, bounce rate and session length from before that date are not comparable with after it.` : ''

  const ctx = useMemo(() => ({ from, to, includeExcluded: !hideInternal, deviceType, deviceApplies, salesBasis, salesApplies, compare: reportCompare, tick, bump: () => setTick((x) => x + 1), meta, reloadMeta: loadMeta, go, back, backLabel: routeLabel(backTab), prefill, rangeText, prevText }),
    [tab, backTab, from, to, hideInternal, deviceType, deviceApplies, salesBasis, salesApplies, reportCompare, tick, meta, prefill, rangeText, prevText])
  const activeFilters = [
    !hideInternal && ['All traffic', () => setHideInternal(true)],
    deviceApplies && deviceType && [DEVICE_OPTIONS.find(([key]) => key === deviceType)?.[1] || deviceType, () => setDeviceType('')],
    salesApplies && salesBasis && [SALES_OPTIONS.find(([key]) => key === salesBasis)?.[1] || salesBasis, () => setSalesBasis('')],
  ].filter(Boolean)
  const showReportFilters = !isCatalog && !['gmc', 'realtime', 'exclusions', 'data', 'dictionary', 'person', 'session', 'order'].includes(tab)
  const startRefresh = async () => {
    setStartingRefresh(true)
    setRefreshError('')
    try {
      const nextJob = await api('/refresh', { method: 'POST', params: { mode: 'full' } })
      setMeta((current) => ({ ...current, job: nextJob }))
      await loadMeta()
    } catch (error) { setRefreshError(error.message) }
    finally { setStartingRefresh(false) }
  }
  let lastGroup = null

  return (
    <FilterCtx.Provider value={ctx}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`} data-section={cur[5] || 'Home'}>
        <a className="skip-content" href="#main-content" onClick={(e) => { e.preventDefault(); mainRef.current?.focus() }}>Skip to content</a>
        {menu && <button type="button" className="rail-backdrop" tabIndex={-1} aria-label="Close navigation" onClick={() => { setMenu(false); menuButtonRef.current?.focus() }} />}
        <aside className={`rail ${menu ? 'open' : ''}`} aria-label="Main navigation" id="main-navigation" ref={railRef}>
          <nav>
            {NAV.map(([k, label, icon, desc, , group]) => {
              const foldable = Boolean(FOLDABLE_GROUPS[group])
              const header = group && group !== lastGroup ? (foldable
                ? <button type="button" className="rail-group rail-group-button" aria-expanded={Boolean(openGroups[group])} aria-label={group}
                    onClick={() => {
                      if (collapsed && window.matchMedia('(min-width: 901px)').matches) {
                        setCollapsed(false)
                        setOpenGroups((current) => ({ ...current, [group]: true }))
                      } else setOpenGroups((current) => ({ ...current, [group]: !current[group] }))
                    }}>
                    <Icon name={FOLDABLE_GROUPS[group]} size={20} className="rail-group-icon" />
                    <span className="rail-group-name">{group}</span><Icon name="chevron" size={15} className="rail-group-chevron" />
                  </button>
                : <div className="rail-group">{group}</div>) : null
              lastGroup = group || lastGroup
              return (
                <div key={k} data-section={group || 'Home'}>
                  {header}
                  {(!foldable || openGroups[group]) && <button type="button" className={`rail-item ${railActive === k ? 'active' : ''}`} onClick={() => { go(k); if (menu) menuButtonRef.current?.focus() }} title={desc} aria-label={label} aria-current={railActive === k ? 'page' : undefined}>
                    <Icon name={icon} /><span className="rail-label">{label}</span>
                  </button>}
                </div>
              )
            })}
          </nav>
          <div className="rail-foot">
            <div className="muted hide-collapsed">
              {c ? `${num(c.events)} events · to ${fmt(last)}` : 'connecting…'}<br />
              Rebuilt {meta?.last_transform ? new Date(meta.last_transform).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–'}
            </div>
            <label className="muted hide-collapsed" style={{ fontSize: 12 }}>Theme{' '}
              <select className="field" value={theme} onChange={(e) => setTheme(e.target.value)}>
                <option value="light">Light</option><option value="dark">Dark</option><option value="auto">Match system</option>
              </select>
            </label>
            <button type="button" className="rail-toggle" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} title={collapsed ? 'Expand menu' : 'Collapse menu'}>
              <Icon name={collapsed ? 'right' : 'left'} size={18} /><span className="rail-label">Collapse</span>
            </button>
          </div>
        </aside>

        <div className="main">
          <header className="topbar2" ref={topbarRef}>
            <div className="report-heading">
              <button type="button" className="icon-btn menu-btn2" ref={menuButtonRef} onClick={() => setMenu(!menu)} aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="main-navigation"><Icon name="menu" /></button>
              <div className="page-title"><h1>{cur[1]}</h1><span className="crumb" title={cur[3]}>{cur[5] ? `${cur[5]} · ` : ''}{cur[3]}</span></div>
              <div className="report-status">
                {job?.running
                  ? <span className="badge warn" role="status">Refreshing dashboard · {job.message || 'working'}</span>
                  : showEventFreshness && lastEvent && <span className={`badge ${freshTone}`} title={`Latest site event ${lastEvent.toLocaleString('en-IN')}`}>Site activity {ageText}</span>}
                {doneMsg && <span className="badge good" role="status">{doneMsg}</span>}
                {job?.error && <span className="badge bad" title={job.error}>Dashboard refresh failed</span>}
                {crossesUpgrade && !hideUpgrade && (
                  <span className="badge info upgrade-chip" title={upgradeText}><Icon name="info" size={14} />Tracking changed
                    <button type="button" className="chip-x" aria-label="Hide tracking note" title="Hide tracking note" onClick={() => { setHideUpgrade(true); try { localStorage.setItem('mi:hide-upgrade', tc) } catch { /* ignore */ } }}>×</button></span>
                )}
              </div>
            </div>
            <div className="report-controls">
            {!noDates && (
              <DatePicker presets={presets} active={active} from={from} to={to} rangeText={rangeText} prevText={prevText} compare={compare} setCompare={tab === 'searches' ? undefined : setCompare}
                setRange={(f, t) => { setFrom(f); setTo(t) }} first={first} last={last} canCompare={canCompare} note={crossesUpgrade ? upgradeText : null} />
            )}
            {showReportFilters && (
              <Popover align="right" width={320} label="Report filters" trigger={({ open, toggle }) => (
                <button type="button" className="pill-btn" aria-expanded={open} onClick={toggle} title="Hidden traffic, devices and which sales count">
                  <Icon name="sliders" size={17} />Report filters{activeFilters.length > 0 && <span className="count-badge">{activeFilters.length}</span>}<Icon name="chevron" size={16} />
                </button>
              )}>
                {(close) => (
                  <div className="filter-pop">
                    <div className="pop-label">Traffic</div>
                    <label className="row-between" style={{ cursor: 'pointer' }}>
                      <span><b style={{ fontWeight: 500 }}>Hide internal &amp; bot traffic</b><br /><small className="muted">Staff, test, dev and non-India traffic{c ? `: ${num(c.sessions_excluded)} sessions, ${num(c.people_excluded)} people` : ''}</small></span>
                      <span className="switch"><input type="checkbox" checked={hideInternal} onChange={(e) => setHideInternal(e.target.checked)} /><i /></span>
                    </label>
                    <button type="button" className="pop-item" onClick={() => { close(); go('exclusions') }}>Edit exclusion rules<Icon name="right" size={16} /></button>
                    <div className="pop-sep" />
                    <div className="pop-label">Device{!deviceApplies && <small className="muted"> · not used on this page (it counts people or campaigns)</small>}</div>
                    <div className="seg">
                      {DEVICE_OPTIONS.map(([v, label]) => (
                        <button key={v} type="button" className={`chip ${deviceType === v ? 'on' : ''}`} aria-pressed={deviceType === v} disabled={!deviceApplies} onClick={() => setDeviceType(v)}>{label}</button>
                      ))}
                    </div>
                    {salesApplies && (
                      <>
                        <div className="pop-sep" />
                        <div className="pop-label">Sales counted</div>
                        <div className="seg">
                          {SALES_OPTIONS.map(([v, label]) => (
                            <button key={v} type="button" className={`chip ${salesBasis === v ? 'on' : ''}`} aria-pressed={salesBasis === v} onClick={() => setSalesBasis(v)}>{label}</button>
                          ))}
                        </div>
                        <small className="muted">All sales = every valid order when it is placed. Cash on delivery is counted before the cash is collected.</small>
                      </>
                    )}
                    {activeFilters.length > 0 && <><div className="pop-sep" /><button type="button" className="pop-item" onClick={() => activeFilters.forEach(([, remove]) => remove())}>Reset report filters</button></>}
                  </div>
                )}
              </Popover>
            )}
            <UpdateButton />
            <button type="button" className="pill-btn" disabled={job?.running || startingRefresh} onClick={startRefresh} title="Pull site activity and the product catalog, then rebuild the reports">
              <Icon name="refresh" size={18} />{job?.running || startingRefresh ? 'Updating…' : 'Refresh dashboard'}
            </button>
            </div>
            {showReportFilters && activeFilters.length > 0 && (
              <div className="report-filter-summary" aria-label="Active report filters">
                {activeFilters.map(([label, remove]) => <button type="button" key={label} className="chip" onClick={remove} aria-label={`Remove report filter ${label}`}>{label} <span aria-hidden="true">×</span></button>)}
              </div>
            )}
          </header>
          {refreshError && <div className="notice" role="alert"><Icon name="alert" size={18} />Could not refresh the dashboard. {refreshError}</div>}
          {showEventFreshness && freshTone === 'bad' && !job?.running && <div className="notice" role="note"><Icon name="info" size={18} />The latest site activity is {ageText}. Use Refresh dashboard to pull newer events.</div>}
          {!isCatalog && deviceType && !deviceApplies && !['exclusions', 'data', 'dictionary', 'gmc'].includes(tab) && <div className="notice" role="note"><Icon name="info" size={18} />The device filter does not apply to this page: it is built on people or campaigns, not on single visits.</div>}
          {dateless && <div className="notice" role="note"><Icon name="info" size={18} />All-time view: the date range does not apply to this page.</div>}
          <main className="page" key={navKey} id="main-content" tabIndex={-1} ref={mainRef}>
            {!isCatalog && meta && !meta.ready
              ? <div className="banner err">No analytics tables yet. Run <span className="mono">python3 run.py</span> or press “Refresh”.</div>
              : <Suspense fallback={<div className="skeleton" style={{ height: 320 }} />}><Page /></Suspense>}
          </main>
        </div>
      </div>
    </FilterCtx.Provider>
  )
}
