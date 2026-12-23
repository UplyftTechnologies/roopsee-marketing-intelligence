import { useCallback, useEffect, useState } from 'react'
import { dt, dur, inr, num, useApi, useFilters, usePageOffset, usePersisted } from '../api'
import ClarityLink from '../components/ClarityLink'
import { VisitPrices } from '../components/EventPrices'
import { Badge, Card, Chips, ExportBtn, Loading, Pager, Search, Table, nextSort } from '../ui'
import { STAGE, STAGE_TONE } from '../shared'
import BulkExclude from '../components/BulkExclude'
import FlagRow from '../components/FlagRow'
import ShareLink from '../components/ShareLink'
import { Journey } from '../components/profile'
import StockViewed from '../components/StockViewed'

// what a session can have done, grouped; each row is a three-way choice: Any / Did / Did not
const GROUPS = [
  ['Shopping', [['product', 'Viewed a product'], ['cart', 'Added to cart'], ['checkout', 'Reached checkout'], ['pay', 'Started payment'], ['order', 'Ordered'], ['oos', 'Saw an out-of-stock product', 'Opened the page of a product that was out of stock']]],
  ['Account', [['login', 'Known user', 'Logged in during this session or at any other time'], ['login_now', 'Logged in this session']]],
  ['Engagement', [['quiz', 'Finished the quiz'], ['search', 'Searched'], ['blog', 'Read a blog', 'Opened a blog article'], ['blog_done', 'Finished a blog', 'Scrolled to the end of a blog article']]],
  ['Revisits', [['returning', 'Returning visitor', 'The same person had visited on an earlier day'], ['after_delivery', 'Came back after delivery', 'A new visit by a buyer after one of their orders was delivered (only orders with a recorded delivery time)'],
    ['tracking', 'Tracked an order', 'Opened order tracking, order history or the courier tracking button'], ['tracking_link', 'Opened a tracking link', 'A visit that started on a /tracking/… page, as from a message or notification']]],
  ['Roop assistant', [['roop', 'Opened Roop', 'Opened the skin-care assistant'], ['roop_asked', 'Asked Roop a question', 'Sent at least one message to the assistant']]],
  ['Delivery', [['address', 'Saved an address', 'Saved a full address with a valid pincode'], ['location', 'Chose pincode / location', 'Typed a pincode, searched a place, used current location or picked a saved address']]],
]
const LABEL = Object.fromEntries(GROUPS.flatMap(([, rows]) => rows.map(([k, l]) => [k, l])))
const PRESETS = [
  ['all', 'All sessions', [], [], 'any', null],
  ['cart_abandoners', 'Cart abandoners', ['cart'], ['order'], 'any', 'cart_abandoners'],
  ['checkout_abandoners', 'Checkout abandoners', ['checkout'], ['order'], 'any', 'checkout_abandoners'],
  ['logged_in', 'Logged in', ['login'], [], 'any', 'logged_in'],
  ['ordered', 'Ordered', ['order'], [], 'any', 'ordered'],
  ['oos', 'Out of stock viewed', ['oos'], [], 'any', 'oos'],
]
const STAGE_SHORT = ['Browsed', 'Product', 'Cart', 'Checkout', 'Payment', 'Ordered']
const TEXT_SORTS = ['name', 'email', 'channel', 'city', 'device', 'campaign', 'adset_name', 'ad_name', 'pincode']
const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x))

/** A campaign / ad set / ad name, shortened; the full name and the id show on hover. */
const AdName = ({ name, id }) => (name
  ? <span className="trunc" style={{ display: 'inline-block', maxWidth: 190, verticalAlign: 'bottom' }} title={id && id !== name && id !== '(not set)' ? `${name}\nid: ${id}` : name}>{name}</span>
  : <span className="muted">–</span>)

const seenText = (r) => (r.oos || []).map((p) => `${p.name} ×${p.n}`).join('; ')

function OrderValue({ r }) {
  if (r.order_value) return <span title={r.order_statuses}><b>{inr(r.order_value)}</b>{r.order_count > 1 ? <span className="muted"> ×{r.order_count}</span> : null}</span>
  if (r.order_other_value) return <span className="muted" title={`${r.order_statuses}: not counted as a sale`}>{inr(r.order_other_value)} <small>({(r.order_statuses || '').split(',')[0].replace('payment_', '')})</small></span>
  return <span className="muted">–</span>
}

// the key the browser keeps this table's column choices under (it was built from the column names before the Clarity column was added)
const COLS_ID = 'Started|Who|Journey|Stage|Order value|Channel|Ad|Place · device|Pincode|Events|Time|Phone|Source / medium|Campaign|Ad id|Ad set id|Landing page|Page views|Region · country|Platform|IP address|Visitor id|Session id'.slice(0, 160)

const AD_MATCH = {id: 'Exact ad id', name: 'Matched by name', probable: 'Probable (name shared by several ads)', unmatched: 'No ad matches', none: 'No ad in the link' }

export default function Sessions() {
  const f = useFilters()
  const pre = f.prefill || {}
  // filters are remembered while you open a session / person and come back; a drill-down from another tab starts fresh
  const sh = pre.share || null  // opened from a shared link
  const fresh = Boolean(pre.search || pre.channel || pre.ad || pre.adset || pre.campaign_id || pre.landing_product || pre.ad_match || pre.region || pre.city || pre.delivery_state || pre.delivery_city || pre.pincode || pre.has || pre.lacks || pre.pain || pre.flow || sh)
  const [search, setSearch] = usePersisted('sessions.search', sh?.search ?? (pre.search || ''), fresh)
  const [channel, setChannel] = usePersisted('sessions.channel', sh?.channel ?? (pre.channel || 'All'), fresh)
  const [has, setHas] = usePersisted('sessions.has', sh?.has ?? pre.has ?? [], fresh)
  const [lacks, setLacks] = usePersisted('sessions.lacks', sh?.lacks ?? pre.lacks ?? [], fresh)
  const [match, setMatch] = usePersisted('sessions.match2', sh?.match ?? 'all', fresh)
  const [only, setOnly] = usePersisted('sessions.only', sh?.only ?? 'counted', fresh)
  const [pincode, setPincode] = usePersisted('sessions.pincode', sh?.pincode ?? pre.pincode ?? '', fresh)
  const [event, setEvent] = usePersisted('sessions.event', sh?.event ?? '', fresh)
  const [ad, setAd] = usePersisted('sessions.ad', sh?.ad ?? pre.ad ?? '', fresh)
  const [adset, setAdset] = usePersisted('sessions.adset', sh?.adset ?? pre.adset ?? '', fresh)
  const [campaignId, setCampaignId] = usePersisted('sessions.campaign_id', sh?.campaignId ?? pre.campaign_id ?? '', fresh)
  const [landing, setLanding] = usePersisted('sessions.landing', sh?.landing ?? pre.landing_product ?? '', fresh)
  const [region, setRegion] = usePersisted('sessions.region', sh?.region ?? pre.region ?? '', fresh)
  const [city, setCity] = usePersisted('sessions.city', sh?.city ?? pre.city ?? '', fresh)
  const [dState, setDState] = usePersisted('sessions.dstate', sh?.dState ?? pre.delivery_state ?? '', fresh)
  const [dCity, setDCity] = usePersisted('sessions.dcity', sh?.dCity ?? pre.delivery_city ?? '', fresh)
  const [adMatch, setAdMatch] = usePersisted('sessions.ad_match', sh?.adMatch ?? pre.ad_match ?? '', fresh)
  const [pain, setPain] = usePersisted('sessions.pain', sh?.pain ?? pre.pain ?? null, fresh)  // a number clicked on Pain points
  const painKey = pain ? JSON.stringify(pain) : undefined
  const [stock, setStock] = usePersisted('sessions.stock', sh?.stock ?? '', fresh)  // one product of the Out of stock viewed view
  const [oosTab, setOosTab] = usePersisted('sessions.oos_tab', sh?.oosTab ?? 'products', fresh)
  const [stillOut, setStillOut] = usePersisted('sessions.oos_still', sh?.stillOut ?? false, fresh)  // Products: only what is not restocked
  const oos = has.includes('oos')
  const products = oos && oosTab === 'products'
  const [flow, setFlow] = usePersisted('sessions.flow', sh?.flow ?? pre.flow ?? null, fresh)  // a line clicked on Shopper flow
  const flowKey = flow ? JSON.stringify(flow) : undefined
  const adList = useApi('/sessions/ads', { campaign_id: campaignId || undefined, adset: adset || undefined })
  const groups = useApi('/sessions/ad-groups', { campaign_id: campaignId || undefined })
  const nameIn = (list, id) => (list || []).find((x) => x.id === id)?.name || id
  // choosing a campaign (or ad set) keeps a narrower choice only when it belongs to it
  const pickCampaign = (v) => {
    const set = (groups.data?.adsets || []).find((x) => x.id === adset)
    const one = (adList.data || []).find((x) => x.ad_id === ad)
    if (v && adset && set?.campaign_id !== v) setAdset('')
    if (v && ad && one?.campaign_id !== v) setAd('')
    setCampaignId(v)
  }
  const pickAdset = (v) => {
    if (v && ad && (adList.data || []).find((x) => x.ad_id === ad)?.adset_id !== v) setAd('')
    setAdset(v)
  }
  const evNames = useApi('/events/names', {}, { scoped: false })
  const [sort, setSort] = usePersisted('sessions.sort', sh?.sort ?? { key: 'started_at', dir: 'desc' }, fresh)
  const [limit, setLimit] = usePersisted('sessions.limit', 50)
  const [panel, setPanel] = usePersisted('sessions.panel', false)
  const [sel, setSel] = useState(new Set())
  const [compare, setCompare] = useState(null)  // the products of the visit whose price comparison is open
  const closeCompare = useCallback(() => setCompare(null), [])
  const pins = pincode.split(/[\s,]+/).filter((x) => /^\d{6}$/.test(x)).join(',')
  const counts = useApi('/sessions/counts')
  const filters = {
    search, channel: channel === 'All' ? undefined : channel, has: has.join(',') || undefined, lacks: lacks.join(',') || undefined, match,
    only_excluded: only === 'excluded' || undefined, pincode: pins || undefined, event: event.trim() || undefined, ad: ad || undefined, adset: adset || undefined, campaign_id: campaignId || undefined, landing_product: landing || undefined, ad_match: adMatch || undefined, region: region || undefined, city: city || undefined, delivery_state: dState || undefined, delivery_city: dCity || undefined, pain: painKey, flow: flowKey, stock: (oos && stock) || undefined, sort: sort.key, direction: sort.dir, limit,
  }
  const { sort: _sort, direction: _direction, limit: _limit, stock: _stock, ...productFilters } = filters  // the products list shows every product
  const [offset, setOffset] = usePageOffset('sessions', [filters, f.from, f.to, f.includeExcluded, f.deviceType])
  const s = useApi('/sessions', { ...filters, offset })
  useEffect(() => { setSel(new Set()) }, [stock, oosTab, painKey, flowKey, search, channel, has, lacks, match, only, pins, event, ad, adset, campaignId, landing, adMatch, region, city, dState, dCity, sort, limit, f.from, f.to, f.includeExcluded, f.deviceType])
  const activePreset = PRESETS.find(([, , h, l, m]) => same(h, has) && same(l, lacks) && (h.length < 2 || m === match))?.[0]
  const stateOf = (k) => (has.includes(k) ? 'did' : lacks.includes(k) ? 'not' : 'any')
  const setFlag = (k, st) => {
    setHas((h) => (st === 'did' ? [...h.filter((x) => x !== k), k] : h.filter((x) => x !== k)))
    setLacks((l) => (st === 'not' ? [...l.filter((x) => x !== k), k] : l.filter((x) => x !== k)))
  }
  const clearAll = () => { setStillOut(false); setStock(''); setFlow(null); setPain(null); setHas([]); setLacks([]); setMatch('all'); setPincode(''); setEvent(''); setAd(''); setAdset(''); setCampaignId(''); setLanding(''); setAdMatch(''); setRegion(''); setCity(''); setDState(''); setDCity(''); setChannel('All'); setSearch(''); setOnly('counted') }
  const painTitle = s.data?.pain_title || 'a pain point'
  const activeChips = [
    ...(oos && stock ? [{ id: 'stock', text: `Out of stock: ${stock}`, off: () => setStock('') }] : []),
    ...(flow ? [{ id: 'flow', text: `Shopper flow: ${flow.title}`, off: () => setFlow(null) }] : []),
    ...(pain ? [{ id: 'pain', text: `Pain point: ${painTitle}`, off: () => setPain(null) }] : []),
    ...has.map((k) => ({ id: `d-${k}`, text: `Did: ${LABEL[k]}`, off: () => setFlag(k, 'any') })),
    ...lacks.map((k) => ({ id: `n-${k}`, text: `Did not: ${LABEL[k]}`, off: () => setFlag(k, 'any') })),
    ...(event.trim() ? [{ id: 'ev', text: `Had event: ${event.trim()}`, off: () => setEvent('') }] : []),
    ...(ad ? [{ id: 'ad', text: `Ad: ${(adList.data || []).find((x) => x.ad_id === ad)?.name || ad}`, off: () => setAd('') }] : []),
    ...(adset ? [{ id: 'adset', text: `Ad set: ${nameIn(groups.data?.adsets, adset)}`, off: () => setAdset('') }] : []),
    ...(campaignId ? [{ id: 'cid', text: `Campaign: ${nameIn(groups.data?.campaigns, campaignId)}`, off: () => setCampaignId('') }] : []),
    ...(region ? [{ id: 'reg', text: `Browsing from: ${region.split(',').join(' / ')}`, off: () => setRegion('') }] : []),
    ...(city ? [{ id: 'cty', text: `City: ${city.split(',').join(' / ')}`, off: () => setCity('') }] : []),
    ...(dState ? [{ id: 'dst', text: `Delivery state: ${dState.split(',').join(' / ')}`, off: () => setDState('') }] : []),
    ...(dCity ? [{ id: 'dct', text: `Delivery city: ${dCity.split(',').join(' / ')}`, off: () => setDCity('') }] : []),
    ...(adMatch ? [{ id: 'adm', text: `Ad link: ${AD_MATCH[adMatch]}`, off: () => setAdMatch('') }] : []),
    ...(landing ? [{ id: 'lp', text: `Landed on product: ${landing}`, off: () => setLanding('') }] : []),
    ...(pins ? [{ id: 'pin', text: `Pincode: ${pins.split(',').join(', ')}`, off: () => setPincode('') }] : []),
    ...(channel !== 'All' ? [{ id: 'ch', text: `Channel: ${channel}`, off: () => setChannel('All') }] : []),
    ...(only === 'excluded' ? [{ id: 'ex', text: 'Only hidden sessions', off: () => setOnly('counted') }] : []),
  ]
  const nFilters = activeChips.length
  const toggle = (id) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = (ids, on) => setSel((p) => { const n = new Set(p); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n })

  return (
    <>
      {flow && (
        <div className="banner pain-banner" role="status">
          <button type="button" className="btn small" onClick={() => f.go('flow')}>← Back to Shopper flow</button>
          <span>Showing <b>{flow.title}</b>{s.data ? ` (${num(s.data.total)})` : ''}, in the dates at the top.</span>
          <button type="button" className="btn small" onClick={() => setFlow(null)}>Show all sessions</button>
        </div>
      )}
      {pain && (
        <div className="banner pain-banner" role="status">
          <button type="button" className="btn small" onClick={() => f.go('painpoints', {}, f.prefill?.painBack || 0)}>← Back to Pain points</button>
          <span>Showing the visits behind <b>{painTitle}</b>{s.data ? ` (${num(s.data.total)})` : ''}, in the dates at the top.</span>
          <button type="button" className="btn small" onClick={() => setPain(null)}>Show all sessions</button>
        </div>
      )}
      <div className="chip-row">
        <Search value={search} onChange={setSearch} placeholder="Search session id, IP, phone, name, email, city, campaign, ad set, ad, pincode, or an event name (add_to_cart)…" />
        <Chips value={only} onChange={setOnly} options={[{ value: 'counted', label: 'Normal view' }, { value: 'excluded', label: 'Only hidden (excluded)' }]} />
        <button type="button" className={`btn ${nFilters ? 'primary' : ''}`} aria-expanded={panel} onClick={() => setPanel(!panel)}>
          Session filters{nFilters ? ` · ${nFilters}` : ''} {panel ? '▴' : '▾'}
        </button>
        {(nFilters > 0 || search) && <button type="button" className="btn" onClick={clearAll}>Clear all</button>}
        <ShareLink tab="sessions" state={{ search, channel, has, lacks, match, only, pincode, event, ad, adset, campaignId, landing, adMatch, region, city, dState, dCity, pain, flow, stock, oosTab, stillOut, sort }} />
      </div>
      <div className="chip-row" role="group" aria-label="Quick views">
        <span className="muted" style={{ fontSize: 12 }}>Quick views</span>
        {PRESETS.map(([id, label, h, l, m, key]) => (
          <button key={id} type="button" className={`chip ${activePreset === id ? 'on' : ''}`} onClick={() => { setHas(h); setLacks(l); setMatch('all'); if (id === 'oos') { setStock(''); setOosTab('products'); setStillOut(false) } }}>
            {label}{key && counts.data ? ` (${num(counts.data[key])})` : ''}
          </button>
        ))}
      </div>
      {activeChips.length > 0 && (
        <div className="chip-row" role="status" aria-label="Active filters">
          <span className="muted" style={{ fontSize: 12 }}>Showing sessions with</span>
          {activeChips.map((c) => <button key={c.id} type="button" className="chip on" onClick={c.off} title="Remove this filter">{c.text} ✕</button>)}
        </div>
      )}
      {panel && (
        <Card title="Filter sessions" sub="for each action choose Any (ignore it), Did, or Did not. For example: Added to cart = Did, Ordered = Did not">
          <div className="filter-grid">
            {GROUPS.map(([title, rows]) => (
              <div key={title} className="filter-group">
                <div className="filter-title">{title}</div>
                {rows.map(([k, label, hint]) => <FlagRow key={k} label={label} hint={hint} state={stateOf(k)} onChange={(st) => setFlag(k, st)} />)}
              </div>
            ))}
            <div className="filter-group">
              <div className="filter-title">Source & place</div>
              <label className="flag-row"><span className="flag-name">Channel</span>
                <select className="field" value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Channel">
                  {['All', ...(counts.data?.channels || [])].map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label className="flag-row" title="Sessions that contain this event. Pick from the list or type part of a name; separate several with commas (any of them)"><span className="flag-name">Had event</span>
                <input className="field" list="event-names" value={event} onChange={(e) => setEvent(e.target.value)} placeholder="checked_delivery_pincode" aria-label="Had event" style={{ width: 200 }} />
                <datalist id="event-names">{(evNames.data || []).map((e) => <option key={e.event_name} value={e.event_name}>{`${e.sessions} sessions`}</option>)}</datalist>
              </label>
              {[['Campaign', 'All campaigns', campaignId, pickCampaign, groups.data?.campaigns, 'Only visits from this Meta campaign'],
                ['Ad set', 'All ad sets', adset, pickAdset, groups.data?.adsets, 'Only visits from this Meta ad set']].map(([label, all, value, pick, list, tip]) => (
                <label key={label} className="flag-row" title={tip}><span className="flag-name">{label}</span>
                  <select className="field" value={value} onChange={(e) => pick(e.target.value)} aria-label={label} style={{ maxWidth: 220 }}>
                    <option value="">{all}</option>
                    {value && !(list || []).some((x) => x.id === value) && <option value={value}>{value}</option>}
                    {(list || []).map((x) => <option key={x.id} value={x.id}>{`${x.name || x.id} (${num(x.sessions)})`}</option>)}
                  </select>
                </label>
              ))}
              <label className="flag-row" title="Only visits that came from this Meta ad (the ad id in the link)"><span className="flag-name">Ad</span>
                <select className="field" value={ad} onChange={(e) => setAd(e.target.value)} aria-label="Ad" style={{ maxWidth: 220 }}>
                  <option value="">All ads</option>
                  {ad && !(adList.data || []).some((x) => x.ad_id === ad) && <option value={ad}>{ad}</option>}
                  {(adList.data || []).map((x) => <option key={x.ad_id} value={x.ad_id}>{`${x.name || x.ad_id} (${num(x.sessions)})`}</option>)}
                </select>
              </label>
              <label className="flag-row" title="How sure we are about the ad: the link held the ad's id, held the name of one ad, held a name several ads share (the likeliest is chosen), or matched no ad"><span className="flag-name">Ad link</span>
                <select className="field" value={adMatch} onChange={(e) => setAdMatch(e.target.value)} aria-label="Ad link" style={{ maxWidth: 220 }}>
                  <option value="">Any</option>
                  {Object.entries(AD_MATCH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className="flag-row" title="The pincode the visitor typed or picked as their delivery location"><span className="flag-name">Pincode</span>
                <input className="field" value={pincode} onChange={(e) => setPincode(e.target.value)} placeholder="400001, 560001" aria-label="Pincode" style={{ width: 150 }} />
              </label>
              {pincode && pins === '' && <div className="muted" style={{ fontSize: 12 }}>6-digit pincodes, separated by commas</div>}
            </div>
          </div>
          {has.length > 1 && (
            <div className="chip-row" style={{ marginTop: 12 }}>
              <span className="muted" style={{ fontSize: 12 }}>With several Did choices, show sessions that did</span>
              <Chips value={match} onChange={setMatch} options={[{ value: 'all', label: 'All of them' }, { value: 'any', label: 'Any one of them' }]} />
            </div>
          )}
        </Card>
      )}
      {oos && (
        <Chips value={oosTab} onChange={(v) => { if (v === 'products') setStock(''); setOosTab(v) }}
          options={[{ value: 'products', label: 'Products' }, { value: 'visits', label: `Visits${s.data ? ` (${num(s.data.total)})` : ''}` }]} />
      )}
      {products && <StockViewed params={productFilters} stillOut={stillOut} onStillOut={setStillOut} onPick={(name) => { setStock(name); setOosTab('visits') }} />}
      {!products && <Loading state={s}>
        {({ rows, total }) => {
          const chosen = rows.filter((r) => sel.has(r.session_id))
          return (
            <Card title={`${num(total)} sessions`} sub="click a row for the full session · click a column title to sort · tick rows to exclude them in bulk"
              right={<ExportBtn name="sessions" rows={rows} fields={[...(pain ? [['What went wrong', 'pain_why']] : []), ...(oos ? [['Out of stock seen', seenText]] : []), ['Started', 'started_at'], ['Name', 'name'], ['Email', 'email'], ['Phone', 'phone10'], ['Journey', 'key_events'], ['Order value', 'order_value'], ['Channel', 'channel'], ['Campaign', 'campaign_name'], ['Ad set', 'adset_name'], ['Ad', 'ad_name'], ['Campaign tag', 'campaign'], ['City', 'city'], ['Pincode', 'pincode'], ['Device', 'device'], ['Events', 'events'], ['Seconds', 'duration_s'], ['IP', 'ip'], ['Session id', 'session_id']]} />}>
              <BulkExclude rows={chosen} noun="sessions" onClear={() => setSel(new Set())} fields={[
                { label: 'browser', kind: 'visitor_id', get: (r) => r.visitor_key }, { label: 'user account', kind: 'user_id', get: (r) => r.user_id },
                { label: 'phone number', kind: 'phone', get: (r) => r.phone10 }, { label: 'IP address', kind: 'ip', get: (r) => r.ip }, { label: 'session', kind: 'session_id', get: (r) => r.session_id },
              ]} />
              <Table key={pain ? 'pain' : oos ? 'oos' : 'all'} id={pain ? 'sessions-pain' : oos ? 'sessions-oos' : COLS_ID} scroll selectable selected={sel} onToggle={toggle} onToggleAll={toggleAll} rowId={(r) => r.session_id}
                sort={sort} onSort={(k) => setSort(nextSort(sort, k, TEXT_SORTS))}
                onRow={(r) => f.go('session', { key: r.session_id })} rowClass={(r) => {
                  const events = (r.key_events || '').split(' > ')
                  const highlighted = r.key_milestone ?? (r.stage >= 2 || !!r.user_id || events.some((e) => ['add_to_cart', 'checkout_view', 'order_placed', 'login', 'address'].includes(e)))
                  return `${r.is_excluded ? 'excluded' : ''} ${highlighted ? 'session-key-event' : ''}`.trim()
                }} cols={[
                  { label: 'Started', cls: 'nw', sortBy: 'started_at', render: (r) => <>{dt(r.started_at)}{r.is_excluded && <div><Badge tone="bad">excluded</Badge></div>}</> },
                  { label: 'Clarity', cls: 'nw', render: (r) => <ClarityLink r={r} from={f.from} to={f.to} /> },
                  { label: 'Prices', cls: 'nw', render: (r) => (r.products?.length
                    ? <button type="button" className="btn small no-copy" onClick={(e) => { e.stopPropagation(); setCompare(r.products) }} title={r.products.map((p) => `${p.did}: ${p.name}`).join('\n')}>Compare prices{r.products.length > 1 ? ` (${r.products.length})` : ''}</button>
                    : <span className="muted" title="No product could be identified in this visit">–</span>) },
                  { label: 'Who', cls: 'nw', sortBy: 'name', render: (r) => (
                    <div style={{ maxWidth: 200 }}>
                      {r.name || (r.phone10 ? <span className="mono">{r.phone10}</span> : <span className="muted" title="Never logged in on this browser">Guest</span>)}
                      {r.email && <div className="muted trunc" style={{ fontSize: 11.5 }} title={r.email}>{r.email}</div>}
                    </div>
                  ) },
                  ...(pain ? [{ label: 'What went wrong', render: (r) => <div className="pain-why" title={r.pain_why || ''}>{r.pain_why || <span className="muted">–</span>}</div> }] : []),
                  ...(oos ? [{ label: 'Out of stock seen', render: (r) => (r.oos?.length
                    ? <div style={{ minWidth: 200, maxWidth: 280 }} title={seenText(r)}>{r.oos.map((p) => <div key={p.name} className="trunc">{p.name}{p.n > 1 ? <b> ×{p.n}</b> : null}</div>)}</div>
                    : <span className="muted">–</span>) }] : []),
                  { label: 'Journey', render: (r) => <div style={{ minWidth: 220, maxWidth: 300 }}>{r.key_events ? <Journey keyEvents={r.key_events} /> : <span className="muted">{r.events} event{r.events === 1 ? '' : 's'}, no key action</span>}</div> },
                  { label: 'Stage', cls: 'nw', sortBy: 'stage', render: (r) => <span title={STAGE[r.stage]}><Badge tone={STAGE_TONE[r.stage]}>{STAGE_SHORT[r.stage]}</Badge></span> },
                  { label: 'Order value', num: true, sortBy: 'order_value', render: (r) => <OrderValue r={r} /> },
                  { label: 'Channel', cls: 'nw', sortBy: 'channel', render: (r) => <span title={`${r.source} / ${r.medium} / ${r.campaign}`}>{r.channel}</span> },
                  { label: 'Campaign', key: 'campaign_name', cls: 'nw', sortBy: 'campaign', render: (r) => <AdName name={r.campaign_name} id={r.campaign} /> },
                  { label: 'Ad set', key: 'adset_name', cls: 'nw', sortBy: 'adset_name', render: (r) => <AdName name={r.adset_name} id={r.adset_id} /> },
                  { label: 'Ad', cls: 'nw', sortBy: 'ad_name', render: (r) => (r.ad_id ? <span><AdName name={r.ad_name || r.ad_id} id={r.ad_id} />{r.ad_match === 'name' || r.ad_match === 'probable' ? <> <Badge tone={r.ad_match === 'probable' ? 'warn' : ''}>{r.ad_match === 'probable' ? 'probable' : 'by name'}</Badge></> : null}{r.roop_opened ? <> <Badge tone="good">Roop</Badge></> : null}</span> : (r.roop_opened ? <Badge tone="good">Roop</Badge> : <span className="muted">–</span>)) },
                  { label: 'Place · device', cls: 'nw', sortBy: 'city', render: (r) => `${r.city || r.region || '–'} · ${r.is_app ? 'App' : r.device || '–'}` },
                  { label: 'Pincode', cls: 'mono nw', sortBy: 'pincode', render: (r) => r.pincode || <span className="muted">–</span> },
                  { label: 'Events', num: true, sortBy: 'events', render: (r) => r.events }, { label: 'Time', num: true, sortBy: 'duration_s', render: (r) => dur(r.duration_s) },
                  { label: 'Phone', hidden: true, cls: 'mono nw', render: (r) => r.phone10 || <span className="muted">–</span> },
                  { label: 'Source / medium', hidden: true, cls: 'nw', render: (r) => `${r.source || '–'} / ${r.medium || '–'}` },
                  { label: 'Campaign tag', hidden: true, render: (r) => <span className="trunc" style={{ display: 'block', maxWidth: 200 }} title={r.campaign}>{r.campaign && r.campaign !== '(not set)' ? r.campaign : '–'}</span> },
                  { label: 'Ad id', hidden: true, cls: 'mono nw', render: (r) => r.ad_id || <span className="muted">–</span> },
                  { label: 'Ad set id', hidden: true, cls: 'mono nw', render: (r) => r.adset_id || <span className="muted">–</span> },
                  { label: 'Landing page', hidden: true, render: (r) => <span className="mono trunc" style={{ display: 'block', maxWidth: 220 }} title={r.landing_path}>{r.landing_path || '–'}</span> },
                  { label: 'Page views', hidden: true, num: true, sortBy: 'pageviews', render: (r) => r.pageviews },
                  { label: 'Region · country', hidden: true, cls: 'nw', render: (r) => [r.region, r.country].filter(Boolean).join(', ') || '–' },
                  { label: 'Platform', hidden: true, cls: 'nw', render: (r) => r.platform || '–' },
                  { label: 'IP address', hidden: true, cls: 'mono nw', render: (r) => r.ip || <span className="muted">–</span> },
                  { label: 'Visitor id', hidden: true, cls: 'mono nw', render: (r) => r.visitor_key },
                  { label: 'Session id', hidden: true, cls: 'mono nw', render: (r) => r.session_id },
                ]} rows={rows} empty="No sessions match these filters. Try clearing a filter or widening the date range." />
              <Pager total={total} limit={limit} offset={offset} setOffset={setOffset} setLimit={setLimit} />
              {compare && <VisitPrices products={compare} onClose={closeCompare} />}
            </Card>
          )
        }}
      </Loading>}
    </>
  )
}
