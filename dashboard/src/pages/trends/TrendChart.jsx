import { Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day } from '../../api'
import { axis } from '../../ui'

/** The label of a point: a day, or the days of a week. */
export const spanText = (p) => (p.from === p.to ? day(p.from) : `${day(p.from)} – ${day(p.to)}`)

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The rows a chart draws: one per period, with each series' value (vN) and whether it is a small sample (tN). Also what ChartCard reads on hover. */
export function chartData(series, spend) {
  const n = series[0]?.points.length || 0
  return Array.from({ length: n }, (_, i) => ({
    key: series[0].points[i].key, point: series[0].points[i], spend: spend ? spend[i] : undefined,
    ...Object.fromEntries(series.flatMap((s, j) => [[`v${j}`, s.points[i].v], [`t${j}`, s.points[i].thin]])),
  }))
}

/** One measure over time: a smooth line for each series (one for all chosen ads together, or one per ad), faint spend bars behind a single series,
 *  dotted guides, and a vertical cursor with its day on top. `hoverKey` is the period under the pointer on ANY chart of the board, so they move together.
 *  series = [{ id, label, color, points }], each point { key, from, to, partial, v, thin }. A hollow dot is a small sample. */
export default function TrendChart({ series, metric, spend = null, height = 250, hoverKey = null, onHover = () => {} }) {
  const data = chartData(series, spend)
  const n = data.length
  const dots = n <= 60
  const top = spend ? Math.max(...spend, 1) : 1
  const hover = hoverKey == null ? null : data.find((r) => r.key === hoverKey) || null
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ left: 8, right: 26, top: 30, bottom: 0 }} onMouseMove={(s) => onHover(s?.activeLabel ?? null)} onMouseLeave={() => onHover(null)}>
        <CartesianGrid stroke="var(--grid)" strokeDasharray="2 5" vertical={false} />
        <XAxis dataKey="key" tickFormatter={day} {...axis} minTickGap={32} />
        <YAxis {...axis} domain={[0, 'auto']} width={78} tickFormatter={metric.fmt} allowDecimals={metric.kind !== 'count'}
          label={{ value: short(metric.label, 24), angle: -90, position: 'insideLeft', offset: 2, style: { fill: 'var(--text-muted)', fontSize: 11, textAnchor: 'middle' } }} />
        {spend && <YAxis yAxisId="spend" hide domain={[0, top * 3]} />}
        <Tooltip content={() => null} cursor={false} isAnimationActive={false} />
        {spend && <Bar yAxisId="spend" dataKey="spend" fill="var(--text-muted)" fillOpacity={0.2} radius={[2, 2, 0, 0]} maxBarSize={22} isAnimationActive={false} />}
        {hover && <ReferenceLine x={hover.key} stroke="var(--text-muted)" strokeWidth={1} label={{ value: spanText(hover.point), position: 'top', fill: 'var(--text-primary)', fontSize: 12, fontWeight: 600 }} />}
        {series.map((s, j) => (
          <Line key={s.id} dataKey={`v${j}`} type={n >= 4 ? 'monotone' : 'linear'} stroke={s.color} strokeWidth={2.2} isAnimationActive={false} connectNulls={false} activeDot={false}
            dot={dots ? ({ cx, cy, payload, index }) => (cx == null || cy == null || payload[`v${j}`] == null ? null
              : payload[`t${j}`] ? <circle key={index} cx={cx} cy={cy} r={3} fill="var(--surface-1)" stroke={s.color} strokeWidth={1.5} /> : <circle key={index} cx={cx} cy={cy} r={2.4} fill={s.color} />) : false} />
        ))}
        {hover && series.map((s, j) => (hover[`v${j}`] == null ? null
          : <ReferenceDot key={s.id} x={hover.key} y={hover[`v${j}`]} r={5.5} fill={s.color} stroke="var(--surface-1)" strokeWidth={2} ifOverflow="extendDomain" isFront />))}
      </ComposedChart>
    </ResponsiveContainer>
  )
}
