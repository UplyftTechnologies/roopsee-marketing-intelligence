import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { num, usePersisted } from '../api'
import { Card, Chips, CopyBtn, ExportBtn, axis, rowsToTsv } from '../ui'

const IST_MS = 5.5 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000
/** Minutes since midnight in India, whatever time zone this computer is in. */
const minuteOfDay = (t) => Math.floor(((new Date(t).getTime() + IST_MS) % DAY_MS) / 60000)
const hour12 = (h) => `${h % 12 || 12}`
const half = (h) => (h < 12 ? 'am' : 'pm')
const clock = (m) => `${hour12(Math.floor(m / 60))}:${String(m % 60).padStart(2, '0')} ${half(Math.floor(m / 60))}`

function Tip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return <div className="tip"><div className="tip-row"><span>{p.time}</span><b>{num(p.sessions)} session{p.sessions === 1 ? '' : 's'}</b></div></div>
}

/** How many sessions started in each hour of today, or in each of the last 60 minutes.
 *  `rows`: the sessions on screen. `totals` ({minute of day: sessions}): used instead when the list was cut short and nothing narrows it. */
export default function SessionsOverTime({ rows, totals, now, note }) {
  const [by, setBy] = usePersisted('realtime.graph.by', 'hour')
  let counts = totals
  if (!counts) {
    counts = {}
    for (const r of rows) { const m = minuteOfDay(r.started_at); counts[m] = (counts[m] || 0) + 1 }
  }
  const last = minuteOfDay(now)
  const data = []
  if (by === 'hour') {
    for (let h = 0; h <= Math.floor(last / 60); h += 1) {
      let n = 0
      for (let m = h * 60; m < h * 60 + 60; m += 1) n += counts[m] || 0
      data.push({ label: `${hour12(h)} ${half(h)}`, time: `${hour12(h)} ${half(h)} – ${hour12((h + 1) % 24)} ${half((h + 1) % 24)}`, sessions: n })
    }
  } else {
    for (let m = Math.max(0, last - 59); m <= last; m += 1) data.push({ label: clock(m), time: clock(m), sessions: counts[m] || 0 })
  }
  const fields = [[by === 'hour' ? 'Hour (India time)' : 'Minute (India time)', 'time'], ['Sessions started', 'sessions']]
  const busiest = data.reduce((a, b) => (b.sessions > a.sessions ? b : a), data[0])
  return (
    <Card title="Sessions over time" sub={`${by === 'hour' ? 'sessions started in each hour of today' : 'sessions started in each of the last 60 minutes'} · India time · the current ${by} is still filling${note ? ` · ${note}` : ''}`}
      right={<span className="chip-row">
        <Chips value={by} onChange={setBy} options={[{ value: 'minute', label: 'Per minute' }, { value: 'hour', label: 'Per hour' }]} />
        <ExportBtn rows={data} name={`realtime-sessions-per-${by}`} fields={fields} />
        <CopyBtn getText={() => rowsToTsv(data, fields)} />
      </span>}>
      <div role="img" aria-label={`Sessions per ${by}. Busiest: ${busiest.time} with ${busiest.sessions}.`}>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={data} margin={{ left: 0, right: 12, top: 8, bottom: 0 }} barCategoryGap="20%">
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="label" {...axis} minTickGap={6} />
            <YAxis {...axis} width={44} allowDecimals={false} />
            <Tooltip content={<Tip />} cursor={{ fill: 'var(--surface-2)', opacity: 0.7 }} />
            <Bar dataKey="sessions" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}
