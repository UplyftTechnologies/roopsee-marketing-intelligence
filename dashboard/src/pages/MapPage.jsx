import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { api, inr, num, pct, useApi, useFilters, usePersisted } from '../api'  // places come from the delivery address of each order, never from the IP
import { Card, Chips, Kpi, Loading, Table } from '../ui'

const COLORS = { visits: '#3b82f6', checkouts: '#f59e0b', orders: '#16a34a' }
const ORDER_KINDS = ['visits', 'checkouts', 'orders']  // drawn biggest first, so the smaller circles stay visible on top
const FILL = { visits: 0.22, checkouts: 0.5, orders: 0.85, count: 0.4, no_results: 0.85 }
const LAYER_LABEL = { visits: 'Visits', checkouts: 'Checkouts started', orders: 'Orders' }
const SHADES = [['orders', 'Orders'], ['revenue', 'Revenue']]
const INDIA = [[6.5, 68], [37.2, 97.5]]

/** Where to write a state's name: the middle of its biggest outline, and how big that is (small states are named only when zoomed in). */
function labelSpot(feature) {
  let best = { area: 0, at: null }
  for (const poly of feature.geometry.coordinates) {
    const ring = poly[0]
    let a = 0; let x = 0; let y = 0
    for (let i = 0; i < ring.length - 1; i += 1) {
      const c = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
      a += c; x += (ring[i][0] + ring[i + 1][0]) * c; y += (ring[i][1] + ring[i + 1][1]) * c
    }
    if (Math.abs(a) / 2 > best.area) best = { area: Math.abs(a) / 2, at: [y / (3 * a), x / (3 * a)] }
  }
  return best
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const tip = (a) => `<b>${esc(a.name)}</b><br>Orders: <b>${num(a.orders)}</b><br>Revenue: <b>${inr(a.revenue)}</b>`
  + (a.visits || a.checkouts ? `<br>Visits with this address: ${num(a.visits)} · checkouts started: ${num(a.checkouts)}` : '')

/** The map: state outlines shaded by one measure, with visits, checkouts and orders drawn as circles on top of each other (biggest at the bottom). */
function GeoMap({ areas, states, layers, shade, level, focus, onOpen, kinds = ORDER_KINDS, colors = COLORS, countKey = 'orders', tipFn = tip, label = 'Map of orders by delivery address' }) {
  const el = useRef(null)
  const map = useRef(null)
  const bubbles = useRef(null)
  const outlines = useRef(null)
  const byKey = useRef(new Map())
  const open = useRef(onOpen)
  open.current = onOpen

  useEffect(() => {
    // only India: no background map of the world, just our own state outlines, and no panning or zooming away from the country
    const m = L.map(el.current, { center: [22.5, 82], zoom: 5, zoomSnap: 0.25, maxZoom: 12, maxBounds: [[2, 60], [41, 105]], maxBoundsViscosity: 1, attributionControl: false })
    // The furthest-out zoom is the one that shows the whole country. The first fit must not animate: an animated fit
    // changes the zoom later, so reading it here would give the old, closer zoom and stop "−" short of the full view.
    m.fitBounds(INDIA, { animate: false })
    m.setMinZoom(m.getZoom())
    bubbles.current = L.layerGroup().addTo(m)
    map.current = m
    // a resized box (window, side menu) needs a new furthest-out zoom; a map that was zoomed right out stays that way
    const resized = new ResizeObserver(() => {
      const wasOut = m.getZoom() <= m.getMinZoom()
      m.invalidateSize({ animate: false })
      m.setMinZoom(0)
      const out = m.getBoundsZoom(INDIA)
      if (wasOut) m.fitBounds(INDIA, { animate: false })
      m.setMinZoom(out)
    })
    resized.observe(el.current)
    return () => { resized.disconnect(); m.remove(); map.current = null }
  }, [])

  // state outlines, shaded by the chosen measure at state level
  useEffect(() => {
    const m = map.current
    if (!m || !states) return
    if (outlines.current) outlines.current.remove()
    const byState = new Map(level === 'state' ? areas.map((a) => [a.name, a]) : [])
    const max = Math.max(...[...byState.values()].map((a) => a[shade] || 0), 0)
    outlines.current = L.geoJSON(states, {
      style: (f) => {
        const a = byState.get(f.properties.name)
        const t = max && a ? (a[shade] || 0) / max : 0
        return { color: '#64748b', weight: 0.9, opacity: 0.85, fillColor: '#2563eb', fillOpacity: level === 'state' ? 0.07 + 0.5 * t : 0.06 }
      },
      onEachFeature: (f, layer) => {
        const a = byState.get(f.properties.name)
        if (level === 'state' && a) {
          layer.bindTooltip(tipFn(a), { sticky: true })
          layer.on('click', () => open.current(a))
        } else layer.bindTooltip(esc(f.properties.name), { sticky: true })
      },
    }).addTo(m)
    outlines.current.bringToBack()
  }, [states, areas, shade, level, tipFn])

  // state names, written on the map itself
  useEffect(() => {
    const m = map.current
    if (!m || !states) return undefined
    const names = L.layerGroup().addTo(m)
    const ordersIn = new Map(level === 'state' ? areas.map((a) => [a.name, a[countKey]]) : [])
    const draw = () => {
      names.clearLayers()
      const zoomedIn = m.getZoom() >= 6
      for (const f of states.features) {
        const spot = labelSpot(f)
        const n = ordersIn.get(f.properties.name)
        if (!spot.at || (!zoomedIn && spot.area < 4 && !n)) continue
        L.marker(spot.at, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'map-state', html: `<span>${esc(f.properties.name)}${n ? ` <b>${num(n)}</b>` : ''}</span>`, iconSize: [0, 0] }) }).addTo(names)
      }
    }
    draw()
    m.on('zoomend', draw)
    return () => { m.off('zoomend', draw); names.remove() }
  }, [states, areas, level, countKey])

  // City names: show the most meaningful labels in the current viewport without
  // covering the map in text. More labels appear as the user zooms in.
  useEffect(() => {
    const m = map.current
    if (!m || level !== 'city') return undefined
    const names = L.layerGroup().addTo(m)
    const cityName = (name) => String(name || '').replace(/, [^,]+$/, '')
    const draw = () => {
      names.clearLayers()
      const zoom = m.getZoom()
      const limit = zoom < 6 ? 12 : zoom < 7 ? 24 : zoom < 9 ? 48 : 90
      const used = new Set()
      const candidates = [...areas]
        .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon) && m.getBounds().contains([a.lat, a.lon]))
        .sort((a, b) => b[countKey] - a[countKey] || b.visits - a.visits)
      for (const a of candidates) {
        if (names.getLayers().length >= limit) break
        // Keep a little space between labels. Circle bubbles remain clickable below them.
        const p = m.latLngToContainerPoint([a.lat, a.lon])
        const slot = `${Math.floor(p.x / 96)}:${Math.floor(p.y / 30)}`
        if (used.has(slot)) continue
        used.add(slot)
        L.marker([a.lat, a.lon], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({ className: 'map-city', html: `<span>${esc(cityName(a.name))}${a[countKey] ? ` <b>${num(a[countKey])}</b>` : ''}</span>`, iconSize: [0, 0] }),
        }).addTo(names)
      }
    }
    draw()
    m.on('moveend zoomend', draw)
    return () => { m.off('moveend zoomend', draw); names.remove() }
  }, [areas, level, countKey])

  // circles: visits (blue, biggest) under checkouts (amber) under orders (green)
  useEffect(() => {
    const g = bubbles.current
    if (!g) return
    g.clearLayers()
    byKey.current = new Map()
    const maxV = Math.max(1, ...areas.flatMap((a) => layers.map((k) => a[k] || 0)))
    const R = level === 'state' ? 44 : level === 'city' ? 34 : 22
    const rad = (v) => (v > 0 ? Math.max(3, R * Math.sqrt(v / maxV)) : 0)
    for (const a of areas) {
      for (const k of kinds) {
        if (!layers.includes(k)) continue
        const r = rad(a[k])
        if (!r) continue
        const c = L.circleMarker([a.lat, a.lon], { radius: r, color: colors[k], weight: k === kinds[0] ? 1 : 1.5, fillColor: colors[k], fillOpacity: FILL[k] })
        c.bindTooltip(tipFn(a), { sticky: true })
        c.on('click', () => open.current(a))
        c.addTo(g)
        if (!byKey.current.has(a.key)) byKey.current.set(a.key, c)
      }
    }
  }, [areas, layers, level, kinds, colors, tipFn])

  // "show on map" from the table
  useEffect(() => {
    if (!focus || !map.current) return
    const a = areas.find((x) => x.key === focus.key)
    if (!a) return
    map.current.flyTo([a.lat, a.lon], level === 'state' ? 6 : level === 'city' ? 10 : 12, { duration: 0.8 })
    byKey.current.get(a.key)?.openTooltip()
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="map-box" role="img" aria-label={label} />
}

function OrdersMap({ states }) {
  const f = useFilters()
  const [level, setLevel] = usePersisted('map.level', 'state')
  const [layers, setLayers] = usePersisted('map.circles', ['orders'])
  const [shade, setShade] = usePersisted('map.shadeBy', 'orders')
  const [cityState, setCityState] = usePersisted('map.cityState', '')
  const [focus, setFocus] = useState(null)
  const s = useApi('/geo/areas', { level, basis: 'delivery' })
  const toggle = (k) => setLayers((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]))
  const open = (a) => {  // the orders delivered to this area
    const sets = {}
    for (const fl of a.filters) for (const [k, v] of Object.entries(fl)) if (v) (sets[k] ||= new Set()).add(v)
    const param = { delivery_state: 'state', delivery_city: 'city', pincode: 'pincode' }
    f.go('orders', { place: { name: a.name, ...Object.fromEntries(Object.entries(sets).map(([k, v]) => [param[k], [...v].join(',')])) } })
  }
  const cityStates = level === 'city' ? [...new Set((s.data?.areas || []).map((a) => a.state).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : []

  return (
    <>
      <Card title="Where orders are delivered" sub="order count by delivery address, from the orders table · click an area to list its orders"
        right={<span className="chip-row"><Chips value={level} onChange={setLevel} options={[{ value: 'state', label: 'State' }, { value: 'city', label: 'City' }, { value: 'pincode', label: 'Pincode' }]} /></span>}>
        <div className="chip-row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 12 }}>
          <span className="chip-row">
            {['orders', 'checkouts', 'visits'].map((k) => (
              <label key={k} className="chk" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input type="checkbox" checked={layers.includes(k)} onChange={() => toggle(k)} />
                <i style={{ width: 11, height: 11, borderRadius: '50%', background: COLORS[k], display: 'inline-block' }} /> {LAYER_LABEL[k]}
              </label>
            ))}
          </span>
          {level === 'state' && (
            <label className="muted" style={{ fontSize: 12 }}>Shade states by{' '}
              <select className="field" value={shade} onChange={(e) => setShade(e.target.value)} aria-label="Shade states by">{SHADES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
          )}
          {level === 'city' && (
            <label className="muted" style={{ fontSize: 12 }}>State{' '}
              <select className="field" value={cityState} onChange={(e) => setCityState(e.target.value)} aria-label="Filter cities by state">
                <option value="">All states</option>
                {cityStates.map((state) => <option key={state} value={state}>{state}</option>)}
              </select>
            </label>
          )}
        </div>
        <Loading state={s}>
          {(d) => {
            const stateFiltered = level === 'city' && Boolean(cityState)
            const shownAreas = stateFiltered ? d.areas.filter((a) => a.state === cityState) : d.areas
            const t = stateFiltered ? shownAreas.reduce((sum, a) => ({ orders: sum.orders + a.orders, revenue: sum.revenue + a.revenue }), { orders: 0, revenue: 0 }) : d.totals
            const un = stateFiltered ? { orders: 0, revenue: 0 } : d.unplaced
            return (
              <>
                <div className="kpis" style={{ marginBottom: 10 }}>
                  <Kpi label="Orders" value={num(t.orders)} note={stateFiltered ? `shown for ${cityState}` : 'by delivery address'} />
                  <Kpi label="Revenue" value={inr(t.revenue)} />
                  <Kpi label="Average order" value={inr(t.orders ? t.revenue / t.orders : 0)} />
                  <Kpi label={level === 'state' ? 'States' : level === 'city' ? 'Cities' : 'Pincodes'} value={num(shownAreas.filter((a) => a.orders).length)} note="with at least one order" />
                </div>
                <GeoMap areas={shownAreas} states={states} layers={layers} shade={shade} level={d.level} focus={focus} onOpen={open} />
                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  The same sales orders as the Orders page, placed by their delivery address. “Visits” and “Checkouts started” (off by default) only cover visitors who typed an address or pincode.
                  {' '}Only India is drawn; outlines are for orientation only.
                </div>
                {un.orders > 0 && (
                  <div className="banner" style={{ marginTop: 10 }}>
                    <div><b>Not on the map:</b> {num(un.orders)} order{un.orders === 1 ? '' : 's'} ({inr(un.revenue)}) with an address we cannot place.
                      {d.unplaced_rows.some((r) => r.orders) && <span className="muted"> Most: {d.unplaced_rows.filter((r) => r.orders).sort((a, b) => b.orders - a.orders).slice(0, 5).map((r) => `${r.name} (${num(r.orders)})`).join(', ')}</span>}</div>
                  </div>
                )}
              </>
            )
          }}
        </Loading>
      </Card>

      <Loading state={s}>
        {(d) => (
          <Card title={`By ${level === 'state' ? 'state' : level === 'city' ? 'city' : 'pincode'}`} sub="click a row to list its orders · “Show” flies to it on the map">
            <Table id={`geo-${level}`} rows={(level === 'city' && cityState ? d.areas.filter((a) => a.state === cityState) : [...d.areas]).sort((a, b) => b.orders - a.orders || b.revenue - a.revenue)} onRow={open} empty="Nothing in this range." cols={[
              { label: level === 'state' ? 'State' : level === 'city' ? 'City' : 'Pincode', sortBy: 'name', render: (r) => <b>{level === 'city' && r.state ? r.name.replace(/, [^,]+$/, '') : r.name}</b> },
              ...(level !== 'state' ? [{ label: 'State', sortBy: 'state', render: (r) => r.state || '–' }] : []),
              { label: 'Orders', num: true, sortBy: 'orders', render: (r) => <b>{num(r.orders)}</b> },
              { label: 'Share of orders', num: true, sortBy: (r) => r.orders, render: (r) => pct(d.totals.orders ? r.orders / d.totals.orders : 0, 1) },
              { label: 'Revenue', num: true, sortBy: 'revenue', render: (r) => inr(r.revenue) },
              { label: 'Average order', num: true, sortBy: (r) => (r.orders ? r.revenue / r.orders : 0), render: (r) => (r.orders ? inr(r.revenue / r.orders) : '–') },
              { label: 'Visits with this address', hidden: true, num: true, sortBy: 'visits', render: (r) => num(r.visits) },
              { label: 'Checkouts started', hidden: true, num: true, sortBy: 'checkouts', render: (r) => num(r.checkouts) },
              { label: '', render: (r) => <button type="button" className="btn small" onClick={(e) => { e.stopPropagation(); setFocus({ key: r.key, n: Date.now() }); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Show</button> },
            ]} />
          </Card>
        )}
      </Loading>
    </>
  )
}

// ---------------------------------------------------------------- product views and searches, by where the visitor was browsing from

const PRODUCT_MODES = {
  views: { noun: 'product view', nouns: 'product views', thing: 'product', things: 'products', color: '#7c3aed', all: 'All products' },
  searches: { noun: 'search', nouns: 'searches', thing: 'search term', things: 'search terms', color: '#0891b2', all: 'All search terms' },
}
const VIEW_KINDS = ['count']
const SEARCH_KINDS = ['count', 'no_results']
const KINDS_ONLY_COUNT = ['count']
const viewColors = { count: PRODUCT_MODES.views.color }
const searchColors = { count: PRODUCT_MODES.searches.color, no_results: '#dc2626' }
const searchNoResultColors = { count: '#dc2626' }
const LEVEL_NAME = { state: 'state', city: 'city', pincode: 'pincode' }

function ProductMap({ states, mode }) {
  const m = PRODUCT_MODES[mode]
  const [level, setLevel] = usePersisted('map.level', 'state')
  const [item, setItem] = usePersisted(`map.${mode}.item`, '')
  const [draft, setDraft] = useState(item)
  const [scope, setScope] = usePersisted('map.searches.scope', 'all')
  const [picked, setPicked] = useState(null)
  const [focus, setFocus] = useState(null)
  useEffect(() => { setDraft(item) }, [item])
  useEffect(() => { setPicked(null) }, [mode, level, item, scope])
  const onlyMissed = mode === 'searches' && scope === 'no_results'
  const s = useApi('/geo/products', { kind: mode, level, item: item || undefined, no_results: onlyMissed || undefined })

  const apply = (value, items) => {
    const v = value.trim()
    if (!v) setItem('')
    else if (items.some((i) => i.name.toLowerCase() === v.toLowerCase())) setItem(items.find((i) => i.name.toLowerCase() === v.toLowerCase()).name)
  }
  const kinds = mode === 'views' ? VIEW_KINDS : onlyMissed ? KINDS_ONLY_COUNT : SEARCH_KINDS
  const colors = mode === 'views' ? viewColors : onlyMissed ? searchNoResultColors : searchColors
  const layers = kinds
  const what = onlyMissed ? 'searches with no results' : m.nouns
  const tipFn = useMemo(() => (a) => `<b>${esc(a.name)}</b><br>${esc(what[0].toUpperCase() + what.slice(1))}: <b>${num(a.count)}</b><br>Visits: <b>${num(a.visits)}</b>`
    + (mode === 'searches' && !onlyMissed ? `<br>With no results: <b>${num(a.no_results)}</b>` : '')
    + (a.top.length ? `<br><br>${a.top.slice(0, 3).map((t) => `${esc(t.name)} · ${num(t.count)}`).join('<br>')}` : ''), [mode, onlyMissed, what])

  return (
    <Card title={mode === 'views' ? 'Where products are viewed' : 'Where people search'}
      sub={`${what} by where the visitor was browsing from${level === 'pincode' ? ' (the delivery pincode they typed)' : ' (IP location, approximate)'} · click an area for its top ${m.things}`}
      right={<span className="chip-row"><Chips value={level} onChange={setLevel} options={[{ value: 'state', label: 'State' }, { value: 'city', label: 'City' }, { value: 'pincode', label: 'Pincode entered' }]} /></span>}>
      <Loading state={s}>
        {(d) => {
          const total = d.totals.count
          const placed = total - d.unplaced.count
          const selected = picked && d.areas.find((a) => a.key === picked)
          const open = (a) => setPicked(a.key)
          return (
            <>
              <div className="chip-row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 12 }}>
                <label className="muted" style={{ fontSize: 12 }}>{m.thing[0].toUpperCase() + m.thing.slice(1)}{' '}
                  <input className="field" list={`geo-${mode}-items`} value={draft} placeholder={m.all} aria-label={`Show one ${m.thing}`} style={{ width: 240 }}
                    onChange={(e) => { setDraft(e.target.value); apply(e.target.value, d.items) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') setItem(draft.trim()) }} />
                  <datalist id={`geo-${mode}-items`}>{d.items.map((i) => <option key={i.name} value={i.name}>{num(i.count)}</option>)}</datalist>
                </label>
                {item && <button type="button" className="btn small" onClick={() => setItem('')}>Show all</button>}
                {mode === 'searches' && (
                  <label className="muted" style={{ fontSize: 12 }}>Show{' '}
                    <select className="field" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Which searches">
                      <option value="all">All searches (red = found nothing)</option>
                      <option value="no_results">Only searches that found nothing</option>
                    </select>
                  </label>
                )}
              </div>
              <div className="kpis" style={{ marginBottom: 10 }}>
                <Kpi label={onlyMissed ? 'Searches with no results' : m.nouns[0].toUpperCase() + m.nouns.slice(1)} value={num(total)} note={item ? `for “${item}”` : 'in this date range'} />
                <Kpi label="Visits" value={num(d.totals.visits)} note={mode === 'views' ? 'that viewed a product' : 'that searched'} />
                {mode === 'searches' && !onlyMissed && <Kpi label="Found nothing" value={num(d.totals.no_results)} note={pct(total ? d.totals.no_results / total : 0, 0) + ' of searches'} />}
                <Kpi label={level === 'state' ? 'States' : level === 'city' ? 'Cities' : 'Pincodes'} value={num(d.area_count)} note="on the map" />
              </div>
              <GeoMap areas={d.areas} states={states} layers={layers} shade="count" level={d.level} focus={focus} onOpen={open}
                kinds={kinds} colors={colors} countKey="count" tipFn={tipFn} label={`Map of ${what} by place`} />
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                {level === 'pincode'
                  ? 'Only visits where the visitor typed a delivery pincode can be placed at pincode level, so this is a small part of all visits.'
                  : 'Placed by the visitor’s IP location, which is approximate: mobile networks and VPNs can show another city.'}
                {' '}Same visit rules as the other pages (hidden traffic and duplicate events left out).{mode === 'searches' ? ' Shop-filter dead ends are not counted, as on the Searches page.' : ''}
                {' '}Only India is drawn.
              </div>
              {d.unplaced.count > 0 && (
                <div className="banner" style={{ marginTop: 10 }}>
                  <div><b>Not on the map:</b> {num(d.unplaced.count)} of {num(total)} {what} ({pct(total ? d.unplaced.count / total : 0, 0)}) have no usable {level === 'pincode' ? 'pincode' : 'location'}.
                    {d.unplaced_rows.length > 0 && <span className="muted"> Most: {d.unplaced_rows.slice(0, 5).map((r) => `${r.name} (${num(r.count)})`).join(', ')}</span>}</div>
                </div>
              )}
              {selected && (
                <div style={{ marginTop: 12 }}>
                  <Card title={selected.name} sub={`${num(selected.count)} ${what} from ${num(selected.visits)} visits · ${pct(placed ? selected.count / placed : 0, 1)} of ${what} placed on the map`}
                    right={<button type="button" className="btn small" onClick={() => setPicked(null)}>Close</button>}>
                    <Table id={`geo-${mode}-top`} rows={selected.top} empty={`No ${m.things} in this area.`} cols={[
                      { label: m.thing[0].toUpperCase() + m.thing.slice(1), sortBy: 'name', render: (r) => <b>{r.name}</b> },
                      { label: mode === 'views' ? 'Views' : 'Searches', num: true, sortBy: 'count', render: (r) => num(r.count) },
                      { label: 'Share here', num: true, sortBy: 'count', render: (r) => pct(selected.count ? r.count / selected.count : 0, 0) },
                      { label: '', render: (r) => <button type="button" className="btn small" onClick={() => setItem(r.name)}>Map only this</button> },
                    ]} />
                  </Card>
                </div>
              )}
              <div style={{ marginTop: 12 }}>
                <Card title={`By ${LEVEL_NAME[level]}`} sub={`click a row to see its top ${m.things} · “Show” flies to it on the map`}>
                  <Table id={`geo-${mode}-${level}`} rows={d.areas} onRow={open} empty="Nothing in this range." cols={[
                    { label: level === 'state' ? 'State' : level === 'city' ? 'City' : 'Pincode', sortBy: 'name', render: (r) => <b>{level === 'city' && r.state ? r.name.replace(/, [^,]+$/, '') : r.name}</b> },
                    ...(level !== 'state' ? [{ label: 'State', sortBy: 'state', render: (r) => r.state || '–' }] : []),
                    { label: mode === 'views' ? 'Views' : 'Searches', num: true, sortBy: 'count', render: (r) => <b>{num(r.count)}</b> },
                    { label: 'Share', num: true, sortBy: 'count', render: (r) => pct(total ? r.count / total : 0, 1) },
                    { label: 'Visits', num: true, sortBy: 'visits', render: (r) => num(r.visits) },
                    ...(mode === 'searches' && !onlyMissed ? [
                      { label: 'No results', num: true, sortBy: 'no_results', render: (r) => num(r.no_results) },
                      { label: 'No-result rate', num: true, sortBy: (r) => (r.count ? r.no_results / r.count : 0), render: (r) => pct(r.count ? r.no_results / r.count : 0, 0) },
                    ] : []),
                    { label: `Top ${m.things}`, sortBy: (r) => r.top[0]?.name || '', render: (r) => <span className="muted">{r.top.slice(0, 3).map((t) => `${t.name} (${num(t.count)})`).join(' · ') || '–'}</span> },
                    { label: '', render: (r) => <button type="button" className="btn small" onClick={(e) => { e.stopPropagation(); setFocus({ key: r.key, n: Date.now() }); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Show</button> },
                  ]} />
                </Card>
              </div>
            </>
          )
        }}
      </Loading>
    </Card>
  )
}

const MAP_MODES = [{ value: 'orders', label: 'Orders' }, { value: 'views', label: 'Product views' }, { value: 'searches', label: 'Searches' }]

export default function MapPage() {
  const [mode, setMode] = usePersisted('map.mode', 'orders')
  const [states, setStates] = useState(null)
  useEffect(() => { api('/geo/states').then(setStates).catch(() => setStates(null)) }, [])
  return (
    <>
      <div className="chip-row" style={{ marginBottom: 12 }}>
        <Chips value={mode} onChange={setMode} options={MAP_MODES} />
      </div>
      {mode === 'orders' ? <OrdersMap states={states} /> : <ProductMap key={mode} states={states} mode={mode} />}
    </>
  )
}
