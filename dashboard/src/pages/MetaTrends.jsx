import { useCallback, useEffect, useMemo, useState } from 'react'
import { num, pct, useApi, useFilters, usePersisted } from '../api'
import Icon from '../components/Icon'
import { FilterTags } from '../components/MultiSelect'
import Popover from '../components/Popover'
import { Card, ExportBtn, Kpi, Loading, SERIES } from '../ui'
import { money } from './map/metrics'
import AnalysisCard from './trends/AnalysisCard'
import AdPicker from './trends/AdPicker'
import KpiGrid from './trends/KpiGrid'
import ChartBoard, { MAX_CHARTS } from './trends/ChartBoard'
import MeasureList, { Source } from './trends/MeasureList'
import { spanText } from './trends/TrendChart'
import ZoomBar from './trends/ZoomBar'
import Timeline from './trends/Timeline'
import { changeOf, describeMetric, halvesText, windowsOf } from './trends/analysis.js'
import { QUICK_TREND, TREND_GROUPS, TREND_METRIC, TREND_METRICS, available, explainTrend } from './trends/metrics'
import { buckets, byDate, dayList, pointsOf, resolveRange, rowOver, rowsOver } from './trends/series.js'
import { indexRange, zoomOf } from './trends/zoom.js'
import { DEFAULT_MAIN, DEFAULT_TILES, extrasToShow } from './trends/defaults.js'
import './MetaMap.css'
import './trends/trends.css'

const MAX_LINES = 8  // ads drawn on their own at once: more lines cannot be told apart
const localDay = () => new Date().toLocaleDateString('en-CA')

const Seg = ({ label, value, onChange, options }) => (
  <span className="seg" role="group" aria-label={label}>
    {options.map(([v, text, title]) => <button key={v} type="button" className={value === v ? 'on' : ''} aria-pressed={value === v} title={title} onClick={() => onChange(v)}>{text}</button>)}
  </span>
)

function Trends({ d }) {
  const [picked, setPicked] = usePersisted('metatrend.ads', [])
  const [mode, setMode] = usePersisted('metatrend.mode', 'combined')
  const [grain, setGrain] = usePersisted('metatrend.grain', 'day')
  const [metricId, setMetricId] = usePersisted('metatrend.metric', DEFAULT_MAIN)
  const [bars, setBars] = usePersisted('metatrend.bars', true)
  const [savedExtras, setSavedExtras] = usePersisted('metatrend.extra', null)  // the charts under the main one; null = never changed, so the defaults
  const [zoom, setZoom] = useState(null)  // { from, to } inside the loaded days, or null = all of them
  const compare = mode === 'compare'

  const lookups = useMemo(() => new Map(d.ads.map((a) => [a.ad_id, byDate(a)])), [d])
  const chosen = useMemo(() => d.ads.filter((a) => picked.includes(a.ad_id)), [d, picked])  // in the order of spend
  const effective = chosen.length ? chosen : d.ads  // nothing chosen: all of them together
  const n = effective.length
  const effLookups = useMemo(() => effective.map((a) => lookups.get(a.ad_id)), [effective, lookups])

  const allDates = useMemo(() => dayList(d.from, d.to), [d.from, d.to])
  useEffect(() => { setZoom(null) }, [d.from, d.to])  // a new period starts unzoomed
  const view = useMemo(() => indexRange(allDates, zoom), [allDates, zoom])
  const dates = useMemo(() => allDates.slice(view[0], view[1] + 1), [allDates, view])  // the days in view: every number below is read from these
  const bks = useMemo(() => buckets(dates, grain), [dates, grain])
  const today = localDay()
  const partialDay = dates[dates.length - 1] === today
  const doneDates = useMemo(() => (dates[dates.length - 1] === today ? dates.slice(0, -1) : dates), [dates, today])  // today is still counting

  const lines = compare ? effective.slice(0, MAX_LINES) : []
  const defs = useMemo(() => (compare
    ? lines.map((a, i) => ({ id: a.ad_id, label: a.name, color: SERIES[i % SERIES.length], lookups: [lookups.get(a.ad_id)] }))
    : [{ id: 'all', label: chosen.length === 1 ? chosen[0].name : chosen.length ? `${num(chosen.length)} ads together` : `All ${num(d.ads.length)} ads together`, color: SERIES[0], lookups: effLookups }]),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [compare, effective, lookups, effLookups, chosen, d.ads.length])
  const rows = useMemo(() => defs.map((s) => rowsOver(s.lookups, bks)), [defs, bks])
  const seriesOf = useCallback((m) => defs.map((s, i) => ({ id: s.id, label: s.label, color: s.color, points: pointsOf(m, rows[i], bks) })), [defs, rows, bks])
  const rowOf = useCallback((ds) => rowOver(effLookups, ds), [effLookups])
  const total = useMemo(() => rowOver(effLookups, dates), [effLookups, dates])
  const win = useMemo(() => windowsOf(doneDates), [doneDates])

  const ok = useCallback((m) => available(m, n, compare, grain), [n, compare, grain])
  const metrics = useMemo(() => TREND_METRICS.filter(ok), [ok])
  const wanted = TREND_METRIC[metricId] || TREND_METRIC[DEFAULT_MAIN]
  const metric = ok(wanted) ? wanted : TREND_METRIC[DEFAULT_MAIN]
  const single = ok(TREND_METRIC.frequency)  // one ad, or ads drawn on their own
  const extraIds = useMemo(() => extrasToShow(savedExtras, single), [savedExtras, single])
  const valueOf = (m) => (m.dailyOnly || (m.single && n > 1) ? null : m.value(total))
  const changeFor = (m) => (win && available(m, n, false) ? changeOf(m, rowOf, win) : null)

  const exportRows = useMemo(() => defs.flatMap((s, i) => bks.map((b, k) => ({ ad: s.label, period: b.from === b.to ? b.from : `${b.from} to ${b.to}`, row: rows[i][k] }))), [defs, bks, rows])
  const exportFields = useMemo(() => [['Period', (r) => r.period], ['Ad', (r) => r.ad], ...metrics.map((m) => [m.label, (r) => {
    const v = m.value(r.row)
    return v == null || Number.isNaN(v) ? '' : m.kind === 'count' ? v : Number(v.toFixed(4))
  }])], [metrics])

  // The picture inside the zoom slider: the main measure, day by day, over every loaded day.
  const dayBks = useMemo(() => buckets(allDates, 'day'), [allDates])
  const overview = useMemo(() => pointsOf(metric, rowsOver(metric.single && n > 1 ? defs[0].lookups : effLookups, dayBks), dayBks).map((p) => p.v), [metric, n, defs, effLookups, dayBks])

  // The charts: the main one (its measure is chosen in the row above) and the extra ones the board keeps (each picks its own).
  const showBars = !compare && bars
  const cards = useMemo(() => [{ id: metric.id, main: true }, ...extraIds.map((id) => ({ id, main: false }))].filter((c) => TREND_METRIC[c.id]).map((c) => {
    const m = TREND_METRIC[c.id]
    if (!ok(m)) return { ...c, metric: m, missing: true }
    const periodValues = defs.map((s) => {
      if (m.dailyOnly || (m.single && s.lookups.length > 1)) return null
      const v = m.value(rowOver(s.lookups, dates))
      return v == null || Number.isNaN(v) ? null : v
    })
    // One sentence on how it moved, for a single line over long enough a period (several lines each have their own story).
    const caption = defs.length === 1 && !m.dailyOnly && dates.length >= 6 ? halvesText(describeMetric(m, (ds) => rowOver(defs[0].lookups, ds), dates).halves, dates.length) : null
    return { ...c, metric: m, series: seriesOf(m), spend: showBars && m.id !== 'spend' ? rows[0].map((r) => r.spend || 0) : null, periodValues, caption }
  }), [metric, extraIds, ok, defs, dates, seriesOf, rows, showBars])
  const shown = new Set(cards.map((c) => c.id))
  const addChart = () => {
    const next = QUICK_TREND.map(([id]) => TREND_METRIC[id]).find((m) => m && ok(m) && !shown.has(m.id)) || metrics.find((m) => !shown.has(m.id))
    if (next) setSavedExtras([...extraIds, next.id])
  }
  const addMeasure = (id) => { if (!shown.has(id) && cards.length < MAX_CHARTS) setSavedExtras([...extraIds, id]) }
  const pickCard = (i, id) => (i === 0 ? setMetricId(id) : setSavedExtras(extraIds.map((x, k) => (k === i - 1 ? id : x))))

  if (!dates.length || !d.ads.length) return <div className="empty">No Meta spend in these dates. Pick a range that has some, or press <b>Sync Meta now</b> under Spend and campaigns.</div>
  const missing = picked.length - chosen.length
  const tags = [...chosen.slice(0, 8).map((a) => ({ key: a.ad_id, label: a.name, remove: () => setPicked(picked.filter((x) => x !== a.ad_id)) })),
    ...(chosen.length > 8 ? [{ key: '+', label: `+${chosen.length - 8} more`, remove: () => setPicked(picked.slice(0, -(chosen.length - 8))) }] : [])]
  // The arrow on a tile: the latest days against the same number of days before (7 and 7 when there are 14 days to use), the same reading as the grid below.
  // Nothing is drawn when there are too few days, or too little behind the number (a cost of three orders is not a trend).
  const arrow = (m) => {
    const c = changeFor(m)
    if (!c || !c.ok || c.rel == null) return null
    const steady = Math.abs(c.rel) < 0.02
    return (
      <span title={`Last ${win.n} days against the ${win.n} before: ${m.fmt(c.cur)} against ${m.fmt(c.prev)}`}>
        <small className={`tr-chg ${steady ? '' : c.tone}`}>{steady ? '■ steady' : `${c.rel > 0 ? '▲' : '▼'} ${pct(Math.abs(c.rel), Math.abs(c.rel) < 0.1 ? 1 : 0)}`}</small>
        <span className="muted"> last {win.n} days vs {win.n} before</span>
        <br />
      </span>
    )
  }
  const small = (id, label, tip) => { const m = TREND_METRIC[id]; return <Kpi key={id} label={label} value={m.fmt(valueOf(m))} note={<>{arrow(m)}{tip}</>} onClick={() => setMetricId(id)} hint={`Show ${m.label.toLowerCase()} over time`} /> }

  return (
    <>
      <section className="card mm-controls" aria-label="Trend controls">
        <div className="mm-row">
          <span className="mm-row-name">Ads</span>
          <div className="mm-filters">
            <AdPicker ads={d.ads} value={picked} onChange={setPicked} types={d.types} />
            <Seg label="How to show several ads" value={mode} onChange={setMode} options={[['combined', 'Combined', 'Add the chosen ads up into one line'], ['compare', 'Compare', `One line per ad (up to ${MAX_LINES})`]]} />
            <Seg label="Period of each point" value={grain} onChange={setGrain} options={[['day', 'Daily'], ['week', 'Weekly', 'Monday to Sunday; the first and last week may be partial']]} />
            {!compare && metric.id !== 'spend' && <button type="button" role="switch" aria-checked={bars} className="mm-switch" onClick={() => setBars(!bars)}><i />Spend bars</button>}
          </div>
          <span className="mm-count" aria-live="polite"><b>{num(n)}</b> of {num(d.ads.length)} ads</span>
        </div>
        <FilterTags items={tags} onClear={() => setPicked([])} />
        {missing > 0 && <div className="muted" style={{ fontSize: 12 }}>{num(missing)} saved ad{missing === 1 ? '' : 's'} had no spend in these dates, so {missing === 1 ? 'it is' : 'they are'} not listed.</div>}
        <div className="mm-row mm-which">
          <span className="mm-row-name">Show</span>
          <div className="mm-measure">
            <div className="mm-tabs" role="group" aria-label="Common measures">
              {QUICK_TREND.map(([id, label]) => <button key={id} type="button" className={metric.id === id ? 'on' : ''} aria-pressed={metric.id === id} onClick={() => setMetricId(id)}>{label}</button>)}
            </div>
            <div className="mm-axis mm-picker">
              <Popover label="Choose a measure" trigger={({ open, toggle }) => (
                <button type="button" className={`mm-pick${QUICK_TREND.some(([id]) => id === metric.id) ? '' : ' on'}`} aria-expanded={open} aria-label={`Measure: ${metric.label}`} onClick={toggle}>
                  <b>{metric.label}</b><Source metric={metric} /><Icon name="chevron" size={13} />
                </button>
              )}>
                {(close) => <MeasureList metrics={metrics} current={metric.id} onPick={(id) => { setMetricId(id); close() }} />}
              </Popover>
            </div>
          </div>
        </div>
        <p className="mm-explain"><Source metric={metric} /> {explainTrend(metric)}</p>
      </section>

      <div className="kpis">
        {DEFAULT_TILES.map(([id, label]) => small(id, label, ({
          spend: `${num(n)} ad${n === 1 ? '' : 's'} · ${num(total.impressions)} impressions`,
          orders: `${money(total.revenue)} · ${num(total.visits)} visits`,
          cp_order: total.orders ? `${num(total.orders)} order${total.orders === 1 ? '' : 's'}` : 'no orders yet',
          own_roas: `${money(total.revenue)} revenue`,
          ctr: `${num(total.link_clicks)} link clicks`,
        })[id]))}
      </div>

      <ChartBoard cards={cards} metrics={metrics} onPick={pickCard} onRemove={(k) => setSavedExtras(extraIds.filter((_, j) => j !== k))} onAdd={addChart}
        grainText={grain === 'week' ? 'by week' : 'by day'} subtitle={`${compare ? `${num(lines.length)} ads, each on its own` : defs[0].label} · ${spanText({ from: dates[0], to: dates[dates.length - 1] })}`}
        zoom={<ZoomBar dates={allDates} values={overview} range={view} onChange={(r) => setZoom(zoomOf(allDates, r))} onReset={() => setZoom(null)} />}
        note={<div className="muted tr-board-note">
          {compare && n > MAX_LINES ? `Each chart draws the ${MAX_LINES} ads that spent most of ${num(n)}: choose ads to pick which. ` : ''}
          {showBars ? `Faint bars behind a line are the spend of the same ${grain === 'week' ? 'week' : 'day'}. ` : ''}
          Hover a day on any chart and the others mark the same day. Up to {MAX_CHARTS} charts; the first follows the measure chosen above. <button type="button" className="btn small" onClick={() => { setMetricId(DEFAULT_MAIN); setSavedExtras(null) }}>Reset charts to defaults</button>
        </div>} />

      <AnalysisCard metric={metric} metrics={TREND_METRICS} rowOf={rowOf} dates={doneDates} adCount={n} compare={compare} partialDay={partialDay}
        items={effective.map((a) => ({ ad: a, lookup: lookups.get(a.ad_id) }))} />

      <Card title="Every measure over time" sub={`${compare ? 'one line per ad' : 'all chosen ads together'} · click a measure to chart it above, + adds it as another chart · the figure is for the whole period, the arrow compares the latest days with the days before`}
        right={<ExportBtn name="meta-ad-trends" rows={exportRows} fields={exportFields} />}>
        <KpiGrid groups={TREND_GROUPS} metrics={metrics} value={valueOf} change={changeFor} series={seriesOf} currentId={metric.id} boardIds={shown} canAdd={cards.length < MAX_CHARTS} onAdd={addMeasure}
          onPick={(id) => { setMetricId(id); document.getElementById('tr-board')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} />
        <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>{TREND_METRICS.length - metrics.length > 0 ? `${TREND_METRICS.length - metrics.length} measures are not offered here: reach and frequency are read for a single ad (or ads drawn on their own), and reach only by day. ` : ''}Rates and costs are worked out from the totals of each period, never averaged.</div>
      </Card>
    </>
  )
}

/** Meta Ads → Ad trends: every measure of the ads over time, one ad or several together or side by side, with the analysis written out. */
export default function MetaTrends() {
  const f = useFilters()
  const [tl, setTl] = usePersisted('metatrend.timeline', { mode: 'page' })
  const range = resolveRange(tl, localDay())
  // The timeline's own dates are sent after the page's, so they win; "Page dates" sends none and keeps the page range.
  const s = useApi('/meta/trend', range ? { date_from: range.from, date_to: range.to } : {})
  return (
    <>
      <Timeline tl={tl} setTl={setTl} today={localDay()} pageText={f.rangeText} />
      <Loading state={s}>
        {(d) => (d.connected ? <Trends d={d} /> : <div className="empty">No Meta data yet. Open <b>Spend and campaigns</b> and press <b>Sync Meta now</b>.</div>)}
      </Loading>
    </>
  )
}
