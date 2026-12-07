import { useEffect, useRef, useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, num, pct, useApi, usePersisted } from '../api'
import { Badge, Card, ExportBtn, Kpi, Loading, Table, axis, chartTip } from '../ui'
import Controls from './map/Controls'
import PerformanceChart, { COLOR } from './map/PerformanceChart'
import { BASES, METRIC, METRICS, X_AXES, bestOf, money, overall, ranked, sourceName, total } from './map/metrics'
import './MetaMap.css'

const TOP = 10
// the numbers of the clicked ad, grouped as in the axis list
const PANEL = [['Delivery (Meta)', ['impressions', 'link_clicks', 'clicks', 'lpv', 'ctr', 'cpc', 'cpm']], ['Funnel (Meta)', ['content_views', 'atc', 'checkouts', 'registrations', 'purchases', 'value', 'roas']],
  ['Your tracking', ['visits', 'engaged', 'quiz_started', 'quiz_done', 'product', 'carts', 'checkout_visits', 'orders', 'revenue']], ['Engagement (Meta)', ['video_views', 'engagement', 'reactions', 'saves', 'comments', 'messages', 'wishlist']]]

/** The clicked ad: its picture, numbers and daily spend against results. */
function AdPanel({ ad, metric, types, onClose }) {
  const s = useApi('/meta/map/ad', { ad_id: ad.ad_id })
  const ref = useRef(null)
  useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [ad.ad_id])
  return (
    <div ref={ref}>
      <Card title={ad.name} sub={`${ad.campaign} · ${ad.adset}`} right={<button type="button" className="btn small" onClick={onClose}>Close</button>}>
        <div className="mm-panel">
          <div className="mm-shot">
            {ad.image ? <img src={ad.image} alt={`Creative of ${ad.name}`} /> : <div className="empty">No picture saved</div>}
            <div className="chip-row"><span className="mm-key"><i style={{ background: COLOR[ad.type] }} />{types[ad.type]}</span>{ad.status && <Badge tone={ad.status === 'ACTIVE' ? 'good' : ''}>{ad.status.toLowerCase().replace(/_/g, ' ')}</Badge>}</div>
            <div className="muted mono" style={{ fontSize: 11.5 }}>{ad.ad_id}</div>
            <div className="mm-spend">Spend <b>{money(ad.spend)}</b></div>
          </div>
          <div style={{ minWidth: 0 }}>
            <Loading state={s}>
              {(d) => {
                const days = d.days.map((x) => ({ ...x, shown: metric.value(x) }))
                return (
                  <div style={{ height: 220 }}>
                    <ResponsiveContainer>
                      <ComposedChart data={days} margin={{ left: 0, right: 0, top: 8, bottom: 0 }}>
                        <CartesianGrid stroke="var(--grid)" vertical={false} />
                        <XAxis dataKey="date" tickFormatter={day} {...axis} minTickGap={28} />
                        <YAxis yAxisId="spend" {...axis} width={52} tickFormatter={(v) => `₹${num(v)}`} />
                        <YAxis yAxisId="result" orientation="right" {...axis} width={56} tickFormatter={metric.fmt} />
                        <Tooltip {...chartTip} labelFormatter={day} formatter={(v, n) => [n === 'Spend' ? money(v) : metric.fmt(v), n]} />
                        <Legend />
                        <Bar yAxisId="spend" dataKey="spend" name="Spend" fill="var(--series-1)" opacity={0.7} radius={[2, 2, 0, 0]} />
                        <Line yAxisId="result" dataKey="shown" name={metric.label} stroke="var(--text-primary)" strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                )
              }}
            </Loading>
            {PANEL.map(([title, ids]) => (
              <div key={title} className="mm-group">
                <h4>{title}</h4>
                <dl className="mm-facts">{ids.map((id) => <div key={id} className={id === metric.id ? 'on' : ''}><dt>{METRIC[id].label}</dt><dd>{METRIC[id].fmt(METRIC[id].value(ad))}</dd></div>)}</dl>
              </div>
            ))}
          </div>
        </div>
      </Card>
    </div>
  )
}

export default function MetaMap() {
  const [chosen, setMetric] = usePersisted('metamap.metric', 'purchases')
  const [across, setAcross] = usePersisted('metamap.x', 'spend')
  const [scale, setScale] = usePersisted('metamap.axisScale', 'linear')
  const [minSpend, setMinSpend] = usePersisted('metamap.minspend', '')
  const [minimum, setMinimum] = usePersisted('metamap.minimum', {})  // per kind of sample; empty = the usual one
  const [campaigns, setCampaigns] = usePersisted('metamap.campaigns', [])
  const [adsets, setAdsets] = usePersisted('metamap.adsets', [])
  const [off, setOff] = usePersisted('metamap.off', [])  // ad types switched off in the colour key
  const [active, setActive] = usePersisted('metamap.activeOnly', true)
  const [selected, setSelected] = useState('')
  const s = useApi('/meta/map')
  const m = METRIC[chosen] || METRIC.purchases
  const x = X_AXES.find((a) => a.id === across) || X_AXES[0]
  const [baseName, usual] = BASES[m.base] || []
  const need = m.base ? (minimum[m.base] === undefined || minimum[m.base] === '' ? usual : Number(minimum[m.base])) : 0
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
        const base = inCampaign.filter((a) => (!adsets.length || adsets.includes(a.adset_id)) && (!active || a.status === 'ACTIVE') && a.spend >= (Number(minSpend) || 0))
        const typed = base.filter((a) => !off.includes(a.type))
        const ads = m.base ? typed.filter((a) => (a[m.base] || 0) >= need) : typed  // too small a sample to compare
        const tooSmall = typed.length - ads.length
        const list = ranked(m, ads)
        const best = bestOf(m, ads)
        const spend = total(ads, 'spend')
        const whole = overall(m, ads)
        const without = m.kind === 'count' ? ads.filter((a) => !a[m.id]).length : m.kind === 'cost' ? ads.filter((a) => m.value(a) == null).length : 0
        const back = m.returns || (m.source === 'Meta' ? 'value' : 'revenue')
        const topShare = spend ? total([...ads].sort((a, b) => b.spend - a.spend).slice(0, TOP), 'spend') / spend : 0
        const current = ads.find((a) => a.ad_id === selected)
        const tags = [
          ...campaigns.map((v) => ({ key: v, label: `Campaign: ${d.ads.find((a) => a.campaign_id === v)?.campaign || v}`, remove: () => setCampaigns(campaigns.filter((y) => y !== v)) })),
          ...adsets.map((v) => ({ key: v, label: `Ad set: ${d.ads.find((a) => a.adset_id === v)?.adset || v}`, remove: () => setAdsets(adsets.filter((y) => y !== v)) })),
        ]
        const tile = m.kind === 'count'
          ? (m.one ? <Kpi label={`Cost per ${m.one}`} value={money(whole ? spend / whole : null)} note={`by ${sourceName(m)}`} /> : <Kpi label="Ads with any" value={num(ads.length - without)} note={`${num(without)} with none`} />)
          : <Kpi label={m.kind === 'cost' ? 'Ads with a cost' : 'Ads compared'} value={num(ads.length - without)} note={m.base ? `${num(tooSmall)} left out: under ${num(need)} ${baseName}` : `${num(without)} with nothing to divide by`} />
        const dirty = campaigns.length || adsets.length || off.length || !active || minSpend !== '' || Object.values(minimum).some((v) => v !== '')
        const reset = () => { setCampaigns([]); setAdsets([]); setOff([]); setActive(true); setMinSpend(''); setMinimum({}) }
        return (
          <>
            <Controls metric={m} axisX={x} scale={scale} onMetric={setMetric} onAxis={setAcross} onScale={setScale}
              campaign={{ options: options('campaign_id', 'campaign', d.ads), value: campaigns, onChange: (v) => { setCampaigns(v); setAdsets([]) } }}
              adset={{ options: options('adset_id', 'adset', inCampaign), value: adsets, onChange: setAdsets }}
              minSpend={minSpend} onMinSpend={setMinSpend}
              sample={m.base ? { name: baseName, usual, value: minimum[m.base], onChange: (v) => setMinimum({ ...minimum, [m.base]: v }) } : null}
              active={active} onActive={setActive} shown={ads.length} all={d.ads.length} onReset={dirty ? reset : null}
              tags={tags} onClearTags={() => { setCampaigns([]); setAdsets([]) }} />
            {!d.types_synced && <div className="banner">Ad types are guessed from names for now. Press <b>Sync Meta now</b> (under Spend and campaigns) once to get them from Meta.</div>}
            <div className="kpis">
              <Kpi label="Spend" value={money(spend)} note={`${num(ads.length)} ads shown`} />
              <Kpi label={m.label} value={m.fmt(whole)} note={m.kind === 'count' ? `${num(ads.length - without)} ads with any · ${num(without)} with none` : `all shown ads together · ${sourceName(m)}`} />
              {tile}
              <Kpi label={`Return on spend (${back === 'value' ? 'Meta' : 'yours'})`} value={spend ? `${(total(ads, back) / spend).toFixed(2)}×` : '–'} note={`${money(total(ads, back))} ${back === 'value' ? 'purchase value' : 'revenue'}`} />
            </div>
            <Card title="Performance map" sub={`${x.label.toLowerCase()} (across) against ${m.label.toLowerCase()} (up), ${scale === 'linear' ? 'linear' : 'log'} scale · each picture is an ad: hover for its numbers, click to open it`}
              right={ads.length > TOP ? <div className="mm-top"><span>{TOP} biggest ads</span><b>{pct(topShare, 1)} of spend</b></div> : null}>
              {ads.length ? <PerformanceChart ads={ads} metric={m} axisX={x} scale={scale} best={best} selected={selected} onSelect={(id) => setSelected(selected === id ? '' : id)} types={d.types} />
                : <div className="empty">No ad matches these dates and filters{m.base && tooSmall ? `: ${num(tooSmall)} are under the minimum of ${num(need)} ${baseName}` : ''}.</div>}
              <div className="mm-legend" role="group" aria-label="Ad types">
                {Object.entries(d.types).map(([k, label]) => {
                  const n = base.filter((a) => a.type === k).length
                  if (!n) return null
                  return <button type="button" key={k} className={`mm-key${off.includes(k) ? ' off' : ''}`} aria-pressed={!off.includes(k)} title="Show or hide this type" onClick={() => setOff(off.includes(k) ? off.filter((y) => y !== k) : [...off, k])}><i style={{ background: COLOR[k] }} />{label} <b>{num(n)}</b></button>
                })}
                <span className="muted">bigger picture = more spend{best ? ` · #1 = ${m.lower ? 'lowest' : m.kind === 'count' ? 'most' : 'highest'} ${m.label.toLowerCase()}` : ''}</span>
              </div>
              {m.base && tooSmall > 0 && <div className="muted" style={{ fontSize: 12 }}>{num(tooSmall)} ads under {num(need)} {baseName} are left out, so a lucky handful cannot lead.</div>}
            </Card>
            {current && <AdPanel ad={current} metric={m} types={d.types} onClose={() => setSelected('')} />}
            <Card title="The same ads as a list" sub="best first on the measure shown · click a row to open the ad · the CSV has every measure"
              right={<ExportBtn name="meta-ads-map" rows={list} fields={[['Ad', 'name'], ['Ad id', 'ad_id'], ['Type', (a) => d.types[a.type]], ['Campaign', 'campaign'], ['Ad set', 'adset'], ['Status', 'status'], ['Spend', 'spend'],
                ...METRICS.map((y) => [y.label, (a) => { const v = y.value(a); return v == null ? '' : y.kind === 'count' ? v : Number(v.toFixed(4)) }])]} />}>
              <Table key={`${m.id}-${x.id}`} id="meta-map-list" scroll pinFirst rows={list} resetKey={JSON.stringify([m.id, x.id, campaigns, adsets, off, active, minSpend, need])} onRow={(a) => setSelected(a.ad_id)} rowClass={(a) => (a.ad_id === selected ? 'active' : '')} cols={[
                { label: 'Ad', sortBy: 'name', render: (a) => <div className="mm-name">{a.image ? <img src={a.image} alt="" loading="lazy" /> : <span />}<div><div className="trunc" title={a.name}>{a.name}</div><div className="muted trunc" title={`${a.campaign} · ${a.adset}`}>{a.campaign}</div></div></div> },
                { label: 'Type', cls: 'nw', sortBy: 'type', render: (a) => <span className="mm-key"><i style={{ background: COLOR[a.type] }} />{d.types[a.type]}</span> },
                { label: 'Spend', num: true, sortBy: 'spend', render: (a) => money(a.spend) },
                ...(x.id !== 'spend' && x.id !== m.id ? [{ label: x.label, num: true, sortBy: x.id, render: (a) => x.fmt(a[x.id]) }] : []),
                { label: m.label, num: true, sortBy: (a) => m.value(a), render: (a) => <b>{m.fmt(m.value(a))}</b> },
                ...(m.kind === 'count' && m.one ? [{ label: 'Cost per one', num: true, sortBy: (a) => (a[m.id] ? a.spend / a[m.id] : null), render: (a) => money(a[m.id] ? a.spend / a[m.id] : null) }] : []),
                ...(m.kind !== 'count' ? [m.top, m.bottom].filter((k) => k !== 'spend' && METRIC[k]).map((k) => ({ label: METRIC[k].label, num: true, sortBy: k, render: (a) => METRIC[k].fmt(a[k]) })) : []),
                { label: 'Return', num: true, sortBy: (a) => (a.spend ? a[back] / a.spend : null), render: (a) => (a.spend ? `${(a[back] / a.spend).toFixed(2)}×` : '–') },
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
