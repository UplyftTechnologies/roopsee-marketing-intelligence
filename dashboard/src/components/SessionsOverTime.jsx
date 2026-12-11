import { memo, useState } from 'react'
import { Bar, BarChart, Brush, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { num, usePersisted } from '../api'
import { Card, Chips, CopyBtn, ExportBtn, axis, rowsToTsv } from '../ui'
import { DayInput, addDays, clock, dayName, half, hour12 } from './days'

export const MAX_COMPARE = 3

function Tip({ active, payload, series, today }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  if (series.length === 1) {
    const n = p[series[0].date]
    return <div className="tip"><div className="tip-row"><span>{p.time}</span><b>{num(n)} session{n === 1 ? '' : 's'}</b></div></div>
  }
  return (
    <div className="tip">
      <div className="tip-row"><b>{p.time}</b></div>
      {series.filter((s) => p[s.date] !== undefined).map((s) => (
        <div className="tip-row" key={s.date}><span className="rt-day"><i style={{ background: s.color }} />{dayName(s.date, today)}</span><b>{num(p[s.date])}</b></div>
      ))}
    </div>
  )
}

/** How many sessions started in each hour or minute of a day, from midnight. Other dates can be drawn over it.
 *  `series`: the day on screen first, then the compared ones: {date, color, counts: {minute of day: sessions} or null while loading, last: its last minute, error}. */
function SessionsOverTime({ series, today, onAdd, onRemove, onRetry, note }) {
  const [by, setBy] = usePersisted('realtime.graph.by', 'hour')
  const [type, setType] = usePersisted('realtime.graph.type', 'bar')
  const [zoom, setZoom] = useState({ from: 0, to: null })  // per minute: the stretch chosen under the graph; `to` null = keep up with the newest minute
  const main = series[0]
  const comparing = series.length > 1
  const ready = series.filter((s) => s.counts)
  const step = by === 'hour' ? 60 : 1
  const end = comparing ? 24 * 60 - 1 : main.last  // days are compared on one midnight-to-midnight axis
  const data = []
  for (let m = 0; m <= end; m += step) {
    const h = Math.floor(m / 60)
    const row = by === 'hour'
      ? { label: `${hour12(h)} ${half(h)}`, time: `${hour12(h)} ${half(h)} – ${hour12(h + 1)} ${half(h + 1)}` }
      : { label: clock(m), time: clock(m) }
    for (const s of ready) {
      if (m > s.last) continue  // today's line stops at now
      let n = 0
      for (let x = m; x < m + step; x += 1) n += s.counts[x] || 0
      row[s.date] = n
    }
    data.push(row)
  }
  const from = Math.min(zoom.from, data.length - 1)
  const to = zoom.to == null ? data.length - 1 : Math.min(zoom.to, data.length - 1)
  const nowMinute = series.find((s) => s.date === today)?.last
  const total = (s, upTo) => Object.entries(s.counts).reduce((sum, [m, n]) => (Number(m) <= upTo ? sum + n : sum), 0)
  const fields = [[by === 'hour' ? 'Hour (India time)' : 'Minute (India time)', 'time'], ...ready.map((s) => [comparing ? dayName(s.date, today) : 'Sessions started', s.date])]
  const full = series.length > MAX_COMPARE
  const quick = [['Day before', addDays(main.date, -1)], ['Week before', addDays(main.date, -7)]]
  const parts = [
    `sessions started in each ${by} of ${comparing ? 'each date' : main.date === today ? 'today' : dayName(main.date, today)}, from 12 am`,
    'India time',
    nowMinute !== undefined && `the current ${by} is still filling`,
    by === 'minute' && 'drag the handles under the graph to zoom',
    note,
  ]
  const Chart = type === 'line' ? LineChart : BarChart
  const common = { data, margin: { left: 0, right: 12, top: 8, bottom: 0 } }
  const frame = [
    <CartesianGrid key="grid" stroke="var(--grid)" vertical={false} />,
    <XAxis key="x" dataKey="label" {...axis} interval={by === 'hour' ? 'preserveEnd' : 'preserveStartEnd'} minTickGap={by === 'hour' ? 6 : 24} />,
    <YAxis key="y" {...axis} width={44} allowDecimals={false} />,
  ]
  return (
    <Card title="Sessions over time" sub={parts.filter(Boolean).join(' · ')}
      right={<span className="chip-row">
        <Chips value={by} onChange={(v) => { setBy(v); setZoom({ from: 0, to: null }) }} options={[{ value: 'minute', label: 'Per minute' }, { value: 'hour', label: 'Per hour' }]} />
        <ExportBtn rows={data} name={`realtime-sessions-per-${by}-${main.date}`} fields={fields} />
        <CopyBtn getText={() => rowsToTsv(data, fields)} />
      </span>}>
      <div className="chip-row rt-compare">
        <span className="muted">Compare with</span>
        {quick.map(([label, d]) => (
          <button key={label} type="button" className="chip" title={dayName(d, today)} disabled={full || series.some((s) => s.date === d)} onClick={() => onAdd(d)}>{label}</button>
        ))}
        {full ? <span className="muted">Up to {MAX_COMPARE} dates: remove one to add another.</span>
          : <DayInput value="" max={today} onPick={onAdd} label="Compare with another date" clear />}
        {zoom.from > 0 || zoom.to != null ? by === 'minute' && <button type="button" className="btn small" onClick={() => setZoom({ from: 0, to: null })}>Reset zoom</button> : null}
        <span className="chip-row rt-type" role="group" aria-label="Graph type">
          <Chips value={type} onChange={setType} options={[{ value: 'bar', label: 'Bar' }, { value: 'line', label: 'Line' }]} />
        </span>
      </div>
      {comparing && (
        <div className="rt-days">
          {series.map((s, i) => (
            <span className="rt-day" key={s.date}>
              <i style={{ background: s.color }} /><b>{dayName(s.date, today)}</b>
              {s.counts ? <span className="muted">{num(total(s, s.last))} sessions{nowMinute !== undefined && ` · ${num(total(s, nowMinute))} by ${clock(nowMinute)}`}</span>
                : s.error ? <span className="muted" title={s.error}>could not load <button type="button" className="btn small" onClick={() => onRetry(s.date)}>Try again</button></span>
                  : <span className="muted">loading…</span>}
              {i > 0 && <button type="button" className="icon-x" onClick={() => onRemove(s.date)} aria-label={`Stop comparing with ${dayName(s.date, today)}`} title="Remove">✕</button>}
            </span>
          ))}
        </div>
      )}
      <div role="img" aria-label={`Sessions per ${by}: ${ready.map((s) => `${dayName(s.date, today)} ${total(s, s.last)}`).join(', ')}`}>
        <ResponsiveContainer width="100%" height={by === 'minute' ? 260 : 220}>
          <Chart {...common} barCategoryGap={by === 'hour' ? '20%' : '10%'} barGap={0}>
            {frame}
            <Tooltip content={<Tip series={series} today={today} />} cursor={type === 'line' ? true : { fill: 'var(--surface-2)', opacity: 0.7 }} />
            {type === 'line'
              ? [...ready].reverse().map((s) => (  // the day on screen is drawn last, on top
                <Line key={s.date} dataKey={s.date} type="linear" stroke={s.color} strokeWidth={s === main ? 2 : 1.5} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
              ))
              : ready.map((s) => (  // compared dates stand side by side, the day on screen first
                <Bar key={s.date} dataKey={s.date} fill={s.color} radius={by === 'hour' ? [4, 4, 0, 0] : [2, 2, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              ))}
            {by === 'minute' && (
              <Brush dataKey="label" height={26} travellerWidth={10} stroke="var(--text-muted)" fill="var(--surface-2)" startIndex={from} endIndex={to}
                onChange={({ startIndex, endIndex }) => setZoom({ from: startIndex, to: endIndex >= data.length - 1 ? null : endIndex })} />
            )}
          </Chart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

export default memo(SessionsOverTime)  // the page redraws every second to age its rows; the graph only when its numbers change
