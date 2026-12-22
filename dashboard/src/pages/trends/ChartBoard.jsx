import { useState } from 'react'
import Icon from '../../components/Icon'
import Popover from '../../components/Popover'
import { money } from '../map/metrics'
import MeasureList, { Source } from './MeasureList'
import TrendChart, { chartData, spanText } from './TrendChart'

/** The most charts on the board at once. */
export const MAX_CHARTS = 8

/** One chart in the card style: the measure's name as the title (click it to change the measure), a block per line with its name and value
 *  (the value of the day under the pointer, else of the whole period), the line, and a sentence on how it moved. */
function ChartCard({ card, metrics, current, onPick, onRemove, hoverKey, onHover, grainText, subtitle }) {
  const { metric, series, spend, periodValues, caption } = card
  const hovered = hoverKey == null ? null : chartData(series, spend).find((r) => r.key === hoverKey) || null
  const latest = (s) => { for (let i = s.points.length - 1; i >= 0; i--) if (s.points[i].v != null) return s.points[i]; return null }
  return (
    <section className="card tr-chart" aria-label={metric.label}>
      <header className="tr-chart-head">
        <div className="tr-chart-title">
          <Popover align="left" label="Choose a measure" trigger={({ open, toggle }) => (
            <button type="button" className="tr-title-btn" aria-expanded={open} aria-label={`Measure: ${metric.label}. Change it`} onClick={toggle}>
              <h3>{metric.label}</h3><Source metric={metric} /><Icon name="chevron" size={13} />
            </button>
          )}>
            {(close) => <div className="tr-card-pick"><MeasureList metrics={metrics} current={current} onPick={(id) => { onPick(id); close() }} /></div>}
          </Popover>
          <span className="muted tr-chart-sub">{grainText} · {subtitle}</span>
        </div>
        {onRemove && <button type="button" className="tr-x" onClick={onRemove} aria-label={`Remove the ${metric.label} chart`} title="Remove this chart"><Icon name="close" size={14} /></button>}
      </header>
      <div className="tr-lgs">
        {series.map((s, i) => {
          const at = hovered ? hovered[`v${i}`] : periodValues[i] ?? latest(s)?.v ?? null
          const when = hovered ? spanText(hovered.point) : periodValues[i] != null ? 'whole period' : 'latest point'
          return (
            <div className="tr-lg" key={s.id}>
              <i style={{ background: s.color }} />
              <div><span className="trunc" title={s.label}>{s.label}</span><b>{at == null ? '–' : metric.fmt(at)}{hovered && hovered[`t${i}`] ? ' *' : ''}</b><small>{when}</small></div>
            </div>
          )
        })}
        {spend && <div className="tr-lg faint"><i /><div><span>Spend</span><b>{hovered ? money(hovered.spend || 0) : money(Math.round(spend.reduce((x, y) => x + (y || 0), 0) * 100) / 100)}</b><small>{hovered ? spanText(hovered.point) : 'whole period'}</small></div></div>}
      </div>
      <TrendChart series={series} metric={metric} spend={spend} hoverKey={hoverKey} onHover={onHover} />
      {caption && <p className="tr-caption">{caption}</p>}
    </section>
  )
}

/** Up to MAX_CHARTS charts side by side that share one pointer: hover a day on one and the others mark the same day.
 *  cards = [{ id, main, metric, series, spend, periodValues, caption } | { id, main, metric, missing: true }]; the first is the main chart, tied to the measure row above. */
export default function ChartBoard({ cards, metrics, onPick, onRemove, onAdd, grainText, subtitle, zoom, note }) {
  const [hoverKey, setHoverKey] = useState(null)
  return (
    <div className="tr-board-wrap" id="tr-board">
      <div className="tr-board">
        {cards.map((c, i) => (c.missing ? (
          <section className="card tr-chart tr-missing" key={`${c.id}-${i}`}>
            <header className="tr-chart-head"><div className="tr-chart-title"><h3>{c.metric.label}</h3></div>{!c.main && <button type="button" className="tr-x" onClick={() => onRemove(i - 1)} aria-label={`Remove the ${c.metric.label} chart`}><Icon name="close" size={14} /></button>}</header>
            <p className="muted">This measure cannot be drawn for the ads and period chosen (reach and frequency need a single ad, or ads drawn on their own; reach needs daily points). Pick another measure or change the view.</p>
          </section>
        ) : (
          <ChartCard key={`${c.id}-${i}`} card={c} metrics={metrics} current={c.id} onPick={(id) => onPick(i, id)} onRemove={c.main ? null : () => onRemove(i - 1)}
            hoverKey={hoverKey} onHover={setHoverKey} grainText={grainText} subtitle={subtitle} />
        )))}
        {cards.length < MAX_CHARTS && (
          <button type="button" className="tr-add" onClick={onAdd}><b>+</b> Add a chart<small>{MAX_CHARTS - cards.length} more can be added</small></button>
        )}
      </div>
      {zoom}
      {note}
    </div>
  )
}
