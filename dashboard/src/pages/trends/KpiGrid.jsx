import { useEffect, useMemo, useRef, useState } from 'react'
import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts'
import { pct, usePersisted } from '../../api'
import Icon from '../../components/Icon'
import { isEmptyMeasure, matchesFind, rankByChange } from './grid.js'

/** True once the element has been on screen (and stays true), so a chart is built only for what has been looked at. */
function useSeen() {
  const ref = useRef(null)
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !ref.current) return undefined
    const io = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) { setSeen(true); io.disconnect() } }, { rootMargin: '200px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [seen])
  return [ref, seen]
}

function Spark({ metric, series }) {
  const s = useMemo(() => series(metric), [series, metric])
  const n = s[0]?.points.length || 0
  const data = useMemo(() => Array.from({ length: n }, (_, i) => Object.fromEntries(s.map((x, j) => [`v${j}`, x.points[i].v]))), [s, n])
  if (!n || s.every((x) => x.points.every((p) => p.v == null))) return <div className="tr-spark-none">no data</div>
  return (
    <ResponsiveContainer width="100%" height={46}>
      <LineChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
        <YAxis hide domain={['auto', 'auto']} />
        {s.map((x, j) => <Line key={x.id} dataKey={`v${j}`} stroke={x.color} strokeWidth={1.6} dot={false} isAnimationActive={false} />)}
      </LineChart>
    </ResponsiveContainer>
  )
}

/** One measure: click it to chart it large on the board; the + beside it adds it as one more chart without leaving the grid. */
function Cell({ metric, value, change, series, current, onBoard, canAdd, onPick, onAdd }) {
  const [ref, seen] = useSeen()
  const shown = value == null ? '–' : metric.fmt(value)
  const moved = change?.rel != null && Math.abs(change.rel) >= 0.02
  return (
    <div ref={ref} className={`tr-cell${current ? ' on' : ''}`}>
      <button type="button" className="tr-cell-main" aria-pressed={current} onClick={() => onPick(metric.id)} title={`${metric.label}: show it as the main chart`}>
        <span className="tr-cell-top"><span className="tr-cell-name">{metric.label}</span><em className={`mm-src${metric.source === 'Meta' ? '' : ' own'}`}>{metric.source === 'Meta' ? 'Meta' : 'Yours'}</em></span>
        <span className="tr-cell-val">{shown}
          {moved && <small className={`tr-chg ${change.tone}`} title={`Last days against the same number of days before: ${metric.fmt(change.cur)} against ${metric.fmt(change.prev)}`}>{change.rel > 0 ? '▲' : '▼'} {pct(Math.abs(change.rel), Math.abs(change.rel) < 0.1 ? 1 : 0)}</small>}
        </span>
        {seen ? <Spark metric={metric} series={series} /> : <div className="tr-spark-none" />}
      </button>
      <button type="button" className={`tr-cell-add${onBoard ? ' done' : ''}`} disabled={onBoard || !canAdd} onClick={() => onAdd(metric.id)}
        aria-label={onBoard ? `${metric.label} is already charted` : `Add ${metric.label} as a chart`}
        title={onBoard ? 'Already on the chart board' : canAdd ? 'Add as another chart' : 'The chart board is full: remove a chart first'}>
        {onBoard ? <Icon name="check" size={12} /> : '+'}
      </button>
    </div>
  )
}

/** Every measure as a small chart, grouped, with a way to find one and to see the ones that moved most.
 *  `value(m)` and `change(m)` are for the numbers; `series(m)` makes the lines when a cell is seen; `boardIds` are the measures already charted. */
export default function KpiGrid({ groups, metrics, value, change, series, currentId, boardIds, canAdd, onPick, onAdd }) {
  const [find, setFind] = useState('')
  const [source, setSource] = usePersisted('metatrend.grid.source', 'all')   // 'all' | 'Meta' | 'yours'
  const [order, setOrder] = usePersisted('metatrend.grid.order', 'group')    // 'group' | 'moved'
  const [hideEmpty, setHideEmpty] = usePersisted('metatrend.grid.hideempty', true)
  const [shut, setShut] = useState(() => new Set())

  const all = useMemo(() => metrics.map((m) => ({ m, v: value(m), c: change(m) })), [metrics, value, change])
  const kept = (x) => (source === 'all' || (source === 'Meta') === (x.m.source === 'Meta')) && matchesFind(x.m, find)
  const pinned = (x) => x.m.id === currentId || boardIds.has(x.m.id)   // a measure that is charted never disappears from here
  const candidates = all.filter(kept)
  const empty = candidates.filter((x) => isEmptyMeasure(x.m, x.v) && !pinned(x))
  const shown = hideEmpty ? candidates.filter((x) => !empty.includes(x)) : candidates
  const ranked = order === 'moved' ? rankByChange(shown) : null
  const toggle = (g) => setShut((s) => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n })
  const cell = (x) => <Cell key={x.m.id} metric={x.m} value={x.v} change={x.c} series={series} current={x.m.id === currentId} onBoard={boardIds.has(x.m.id)} canAdd={canAdd} onPick={onPick} onAdd={onAdd} />

  return (
    <div className="tr-gridbox">
      <div className="tr-tools">
        <input className="field tr-find" type="search" placeholder="Find a measure…" aria-label="Find a measure" value={find} onChange={(e) => setFind(e.target.value)} />
        <span className="seg" role="group" aria-label="Which source">
          {[['all', 'All'], ['Meta', 'Meta'], ['yours', 'Yours']].map(([v, t]) => <button key={v} type="button" className={source === v ? 'on' : ''} aria-pressed={source === v} onClick={() => setSource(v)}>{t}</button>)}
        </span>
        <span className="seg" role="group" aria-label="Order">
          <button type="button" className={order === 'group' ? 'on' : ''} aria-pressed={order === 'group'} onClick={() => setOrder('group')}>By group</button>
          <button type="button" className={order === 'moved' ? 'on' : ''} aria-pressed={order === 'moved'} onClick={() => setOrder('moved')} title="Every measure that changed, the biggest change first">Biggest change</button>
        </span>
        <button type="button" role="switch" aria-checked={hideEmpty} className="mm-switch" onClick={() => setHideEmpty(!hideEmpty)} title="Measures that are zero or have nothing to divide by">
          <i />Hide empty
        </button>
        {order === 'group' && <button type="button" className="btn small tr-fold" onClick={() => setShut(shut.size ? new Set() : new Set(groups))}>{shut.size ? 'Expand all' : 'Collapse all'}</button>}
        <span className="muted tr-count" aria-live="polite">{ranked ? `${ranked.length} that changed` : `${shown.length} of ${candidates.length}`}{hideEmpty && empty.length ? ` · ${empty.length} empty hidden` : ''}</span>
      </div>

      {ranked ? (
        ranked.length ? <div className="tr-grid">{ranked.map(cell)}</div>
          : <div className="muted tr-none">No measure has a change to show for these dates: it needs at least six days, and enough behind each number.</div>
      ) : (
        <div className="tr-grid-groups">
          {groups.map((g) => {
            const mine = shown.filter((x) => x.m.group === g)
            if (!mine.length) return null
            const closed = shut.has(g)
            return (
              <section key={g} aria-label={g}>
                <button type="button" className="tr-group" aria-expanded={!closed} onClick={() => toggle(g)}>
                  <Icon name="chevron" size={12} /><span>{g}</span><em>{mine.length}</em>
                </button>
                {!closed && <div className="tr-grid">{mine.map(cell)}</div>}
              </section>
            )
          })}
          {!shown.length && <div className="muted tr-none">No measure matches{find ? ` “${find}”` : ' these filters'}.{empty.length ? ' Some empty ones are hidden: switch off Hide empty to see them.' : ''}</div>}
        </div>
      )}
    </div>
  )
}
