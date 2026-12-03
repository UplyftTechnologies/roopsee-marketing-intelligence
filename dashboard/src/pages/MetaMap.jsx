import { useEffect, useRef, useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, inr, num, pct, useApi, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Kpi, Loading, Table, axis, chartTip } from '../ui'
import MultiSelect, { FilterTags } from '../components/MultiSelect'
import PerformanceChart, { COLOR } from './map/PerformanceChart'
import './MetaMap.css'

// what goes up the map: [key, chip, name in sentences, whose number, the money it is returned against]
const METRICS = {
  purchases: { chip: 'Meta purchases', name: 'Meta purchases', source: 'Meta', money: 'value' },
  atc: { chip: 'Meta add-to-carts', name: 'Meta add-to-carts', source: 'Meta', money: 'value' },
  orders: { chip: 'Your orders', name: 'your orders', source: 'your tracking', money: 'revenue' },
  carts: { chip: 'Your cart visits', name: 'your cart visits', source: 'your tracking', money: 'revenue' },
}
const TOP = 10
const ratio = (a, b) => (b ? a / b : null)
const times = (v) => (v == null ? '–' : `${v.toFixed(2)}×`)
const rupee = (v) => (v == null ? '–' : inr(v))
const sum = (list, k) => list.reduce((n, a) => n + (a[k] || 0), 0)

/** The clicked ad: its picture, numbers and daily spend against results. */
function AdPanel({ ad, metric, types, onClose }) {
  const s = useApi('/meta/map/ad', { ad_id: ad.ad_id })
  const ref = useRef(null)
  useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [ad.ad_id])
  const m = METRICS[metric]
  const facts = [['Spend', inr(ad.spend)], ['Impressions', num(ad.impressions)], ['Link clicks', num(ad.link_clicks)], ['Click rate', pct(ratio(ad.link_clicks, ad.impressions), 2)],
    ['Meta add-to-carts', num(ad.atc)], ['Meta purchases', num(ad.purchases)], ['Meta purchase value', inr(ad.value)], ['Meta return on spend', times(ratio(ad.value, ad.spend))],
    ['Your visits', num(ad.visits)], ['Your cart visits', num(ad.carts)], ['Your orders', num(ad.orders)], ['Your revenue', inr(ad.revenue)]]
  return (
    <div ref={ref}>
      <Card title={ad.name} sub={`${ad.campaign} · ${ad.adset}`} right={<button type="button" className="btn small" onClick={onClose}>Close</button>}>
        <div className="mm-panel">
          <div className="mm-shot">
            {ad.image ? <img src={ad.image} alt={`Creative of ${ad.name}`} /> : <div className="empty">No picture saved</div>}
            <div className="chip-row"><span className="mm-key"><i style={{ background: COLOR[ad.type] }} />{types[ad.type]}</span>{ad.status && <Badge tone={ad.status === 'ACTIVE' ? 'good' : ''}>{ad.status.toLowerCase().replace(/_/g, ' ')}</Badge>}</div>
            <div className="muted mono" style={{ fontSize: 11.5 }}>{ad.ad_id}</div>
          </div>
          <div style={{ minWidth: 0 }}>
            <dl className="mm-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            <Loading state={s}>
              {(d) => (
                <div style={{ height: 220 }}>
                  <ResponsiveContainer>
                    <ComposedChart data={d.days} margin={{ left: 0, right: 0, top: 8, bottom: 0 }}>
                      <CartesianGrid stroke="var(--grid)" vertical={false} />
                      <XAxis dataKey="date" tickFormatter={day} {...axis} minTickGap={28} />
                      <YAxis yAxisId="spend" {...axis} width={52} tickFormatter={(v) => `₹${num(v)}`} />
                      <YAxis yAxisId="result" orientation="right" {...axis} width={32} allowDecimals={false} />
                      <Tooltip {...chartTip} labelFormatter={day} formatter={(v, n) => [n === 'Spend' ? inr(v) : num(v), n]} />
                      <Legend />
                      <Bar yAxisId="spend" dataKey="spend" name="Spend" fill="var(--series-1)" opacity={0.7} radius={[2, 2, 0, 0]} />
                      <Line yAxisId="result" dataKey={metric} name={m.chip} stroke="var(--text-primary)" strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Loading>
          </div>
        </div>
      </Card>
    </div>
  )
}

export default function MetaMap() {
  const [metric, setMetric] = usePersisted('metamap.metric', 'purchases')
  const [campaigns, setCampaigns] = usePersisted('metamap.campaigns', [])
  const [adsets, setAdsets] = usePersisted('metamap.adsets', [])
  const [off, setOff] = usePersisted('metamap.off', [])  // ad types switched off in the colour key
  const [active, setActive] = usePersisted('metamap.active', false)
  const [selected, setSelected] = useState('')
  const s = useApi('/meta/map')
  const m = METRICS[metric] || METRICS.purchases
  return (
    <Loading state={s}>
      {(d) => {
        if (!d.connected) return <div className="empty">No Meta data yet. Open <b>Spend and campaigns</b> and press <b>Sync Meta now</b>.</div>
        const options = (id, name, within) => {
          const got = new Map()
          within.forEach((a) => got.set(a[id], { value: a[id], label: a[name] || a[id], n: (got.get(a[id])?.n || 0) + 1 }))
          return [...got.values()].sort((a, b) => b.n - a.n || String(a.label).localeCompare(String(b.label)))
        }
        const inCampaign = d.ads.filter((a) => !campaigns.length || campaigns.includes(a.campaign_id))
        const base = inCampaign.filter((a) => (!adsets.length || adsets.includes(a.adset_id)) && (!active || a.status === 'ACTIVE'))
        const ads = base.filter((a) => !off.includes(a.type))
        // best: most results, and among equals the one that spent least
        const ranked = [...ads].sort((a, b) => b[metric] - a[metric] || a.spend - b.spend)
        const best = ranked[0]?.[metric] > 0 ? ranked[0].ad_id : ''
        const spend = sum(ads, 'spend')
        const results = sum(ads, metric)
        const returned = sum(ads, m.money)
        const topShare = ratio(sum([...ads].sort((a, b) => b.spend - a.spend).slice(0, TOP), 'spend'), spend)
        const without = ads.filter((a) => !a[metric]).length
        const current = ads.find((a) => a.ad_id === selected)
        const tags = [
          ...campaigns.map((v) => ({ key: v, label: `Campaign: ${d.ads.find((a) => a.campaign_id === v)?.campaign || v}`, remove: () => setCampaigns(campaigns.filter((x) => x !== v)) })),
          ...adsets.map((v) => ({ key: v, label: `Ad set: ${d.ads.find((a) => a.adset_id === v)?.adset || v}`, remove: () => setAdsets(adsets.filter((x) => x !== v)) })),
        ]
        return (
          <>
            <Chips value={metric} onChange={setMetric} options={Object.entries(METRICS).map(([value, x]) => ({ value, label: x.chip }))} />
            <div className="fs-bar">
              <MultiSelect label="Campaign" options={options('campaign_id', 'campaign', d.ads)} value={campaigns} onChange={(v) => { setCampaigns(v); setAdsets([]) }} />
              <MultiSelect label="Ad set" options={options('adset_id', 'adset', inCampaign)} value={adsets} onChange={setAdsets} />
              <label className="mm-toggle"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active ads only</label>
            </div>
            <FilterTags items={tags} onClear={() => { setCampaigns([]); setAdsets([]) }} />
            {!d.types_synced && <div className="banner">Ad types are guessed from names for now. Press <b>Sync Meta now</b> (under Spend and campaigns) once to get them from Meta.</div>}
            <div className="kpis">
              <Kpi label="Spend" value={inr(spend)} note={`${num(ads.length)} ads have spent`} />
              <Kpi label={m.chip} value={num(results)} note={`${num(ads.length - without)} ads with any · ${num(without)} with none`} />
              <Kpi label={`Return on spend (${m.source})`} value={times(ratio(returned, spend))} note={`${inr(returned)} ${m.money === 'value' ? 'purchase value' : 'revenue'}`} />
              <Kpi label={`Cost per ${metric === 'atc' ? 'add-to-cart' : metric === 'carts' ? 'cart visit' : metric === 'orders' ? 'order' : 'purchase'}`} value={rupee(ratio(spend, results))} note={`by ${m.source}`} />
            </div>
            <Card title="Performance map" sub={`spend (across) against ${m.name} (up), both on a log scale · each picture is an ad: hover for its numbers, click to open it`}
              right={ads.length > TOP ? <div className="mm-top"><span>{TOP} biggest ads</span><b>{pct(topShare, 1)} of spend</b></div> : null}>
              {ads.length ? <PerformanceChart ads={ads} metric={metric} yName={m.name} best={best} selected={selected} onSelect={(id) => setSelected(selected === id ? '' : id)} types={d.types} />
                : <div className="empty">No ad with spend matches these dates and filters.</div>}
              <div className="mm-legend" role="group" aria-label="Ad types">
                {Object.entries(d.types).map(([k, label]) => {
                  const n = base.filter((a) => a.type === k).length
                  if (!n) return null
                  return <button type="button" key={k} className={`mm-key${off.includes(k) ? ' off' : ''}`} aria-pressed={!off.includes(k)} title="Show or hide this type" onClick={() => setOff(off.includes(k) ? off.filter((x) => x !== k) : [...off, k])}><i style={{ background: COLOR[k] }} />{label} <b>{num(n)}</b></button>
                })}
                <span className="muted">bigger picture = more spend{best ? ' · #1 = most results, least spend among equals' : ''}</span>
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {m.source === 'Meta' ? 'Meta’s own count, within its attribution window: it can report purchases your site never saw.' : 'Your tracked visits tied to the ad, and orders credited to them. Visits whose link did not identify the ad are in no picture.'}
              </div>
            </Card>
            {current && <AdPanel ad={current} metric={metric} types={d.types} onClose={() => setSelected('')} />}
            <Card title="The same ads as a list" sub="click a row to open the ad"
              right={<ExportBtn name="meta-ads-map" rows={ads} fields={[['Ad', 'name'], ['Ad id', 'ad_id'], ['Type', (a) => d.types[a.type]], ['Campaign', 'campaign'], ['Ad set', 'adset'], ['Status', 'status'], ['Spend', 'spend'], ['Impressions', 'impressions'], ['Link clicks', 'link_clicks'], ['Meta add-to-carts', 'atc'], ['Meta purchases', 'purchases'], ['Meta purchase value', 'value'], ['Your visits', 'visits'], ['Your cart visits', 'carts'], ['Your orders', 'orders'], ['Your revenue', 'revenue']]} />}>
              <Table id="meta-map" scroll pinFirst rows={ranked} resetKey={JSON.stringify([metric, campaigns, adsets, off, active])} onRow={(a) => setSelected(a.ad_id)} rowClass={(a) => (a.ad_id === selected ? 'active' : '')} cols={[
                { label: 'Ad', sortBy: 'name', render: (a) => <div className="mm-name">{a.image ? <img src={a.image} alt="" loading="lazy" /> : <span />}<div><div className="trunc" title={a.name}>{a.name}</div><div className="muted trunc" title={`${a.campaign} · ${a.adset}`}>{a.campaign}</div></div></div> },
                { label: 'Type', cls: 'nw', sortBy: 'type', render: (a) => <span className="mm-key"><i style={{ background: COLOR[a.type] }} />{d.types[a.type]}</span> },
                { label: 'Spend', num: true, sortBy: 'spend', render: (a) => inr(a.spend) },
                { label: m.chip, num: true, sortBy: (a) => a[metric], render: (a) => <b>{num(a[metric])}</b> },
                { label: 'Cost per one', num: true, sortBy: (a) => ratio(a.spend, a[metric]), render: (a) => rupee(ratio(a.spend, a[metric])) },
                { label: 'Return', num: true, sortBy: (a) => ratio(a[m.money], a.spend), render: (a) => times(ratio(a[m.money], a.spend)) },
                { label: 'Link clicks', num: true, sortBy: 'link_clicks', render: (a) => num(a.link_clicks) },
                { label: 'Status', hidden: true, render: (a) => (a.status || '–').toLowerCase().replace(/_/g, ' ') },
                { label: 'Ad set', hidden: true, render: (a) => a.adset },
              ]} />
            </Card>
          </>
        )
      }}
    </Loading>
  )
}
