import { useRef } from 'react'
import { centreOn, dragRange } from './zoom.js'
import { spanText } from './TrendChart'

/** The zoom slider under the charts. A small picture of the whole loaded period with a window on it: drag the window to move along,
 *  drag its edges to widen or narrow it, click the picture to put the window there, double-click to show everything again.
 *  dates = every loaded day; values = one number per day for the picture (null = none); range = [first, last] index in view. */
export default function ZoomBar({ dates, values, range, onChange, onReset }) {
  const n = dates.length
  const track = useRef(null)
  const drag = useRef(null)
  const [a, b] = range
  const zoomed = a > 0 || b < n - 1
  const days = b - a + 1

  const begin = (mode) => (e) => {
    e.preventDefault()
    e.stopPropagation()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* a pointer that cannot be captured still drags while it stays over the bar */ }
    drag.current = { mode, x: e.clientX, r: range, w: track.current.getBoundingClientRect().width || 1 }
  }
  const move = (e) => {
    const g = drag.current
    if (!g) return
    const next = dragRange(g.mode, g.r, Math.round(((e.clientX - g.x) / g.w) * n), n)
    if (next[0] !== a || next[1] !== b) onChange(next)
  }
  const end = () => { drag.current = null }
  const jump = (e) => {
    const box = track.current.getBoundingClientRect()
    const at = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * n)))
    onChange(centreOn(at, range, n))
  }
  const key = (mode) => (e) => {
    const step = e.shiftKey ? 7 : 1
    const delta = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
    if (!delta) return
    e.preventDefault()
    onChange(dragRange(mode, range, delta, n))
  }

  // The picture: one line across the loaded days, in a box n wide and 100 high; a gap where a day has no value.
  const real = values.filter((v) => v != null && !Number.isNaN(v))
  const top = Math.max(...real, 0)
  const segs = []
  let cur = []
  values.forEach((v, i) => {
    if (v == null || Number.isNaN(v)) { if (cur.length) segs.push(cur); cur = []; return }
    cur.push(`${i + 0.5},${top > 0 ? 96 - (v / top) * 88 : 96}`)
  })
  if (cur.length) segs.push(cur)

  return (
    <section className="card tr-zoom" aria-label="Zoom">
      <div className="tr-zoom-top">
        <span className="tr-zoom-title">Zoom</span>
        <span className="tr-zoom-text"><b>{spanText({ from: dates[a], to: dates[b] })}</b> · {days} day{days === 1 ? '' : 's'}{zoomed ? ` of ${n}` : ''}</span>
        <button type="button" className="btn small" onClick={onReset} disabled={!zoomed}>Show all {n} days</button>
      </div>
      <div className="tr-zoom-track" ref={track} onPointerDown={jump} onDoubleClick={onReset} title="Drag the window or its edges; double-click to show everything">
        <svg viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden="true">
          {segs.map((s, i) => (s.length > 1
            ? <polyline key={i} points={s.join(' ')} fill="none" stroke="var(--series-1)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
            : <circle key={i} cx={s[0].split(',')[0]} cy={s[0].split(',')[1]} r="1.5" fill="var(--series-1)" />))}
        </svg>
        <i className="tr-zoom-dim" style={{ left: 0, width: `${(a / n) * 100}%` }} />
        <i className="tr-zoom-dim" style={{ left: `${((b + 1) / n) * 100}%`, right: 0 }} />
        <div className="tr-zoom-win" style={{ left: `${(a / n) * 100}%`, width: `${(days / n) * 100}%` }} onPointerDown={begin('move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
        <div className="tr-zoom-h l" style={{ left: `${(a / n) * 100}%` }} role="slider" tabIndex={0} aria-label="Start of the zoom window" aria-valuemin={0} aria-valuemax={b} aria-valuenow={a} aria-valuetext={dates[a]}
          onPointerDown={begin('left')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onKeyDown={key('left')} />
        <div className="tr-zoom-h r" style={{ left: `${((b + 1) / n) * 100}%` }} role="slider" tabIndex={0} aria-label="End of the zoom window" aria-valuemin={a} aria-valuemax={n - 1} aria-valuenow={b} aria-valuetext={dates[b]}
          onPointerDown={begin('right')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onKeyDown={key('right')} />
      </div>
      <div className="tr-zoom-ends"><span>{spanText({ from: dates[0], to: dates[0] })}</span><span className="muted">The numbers, analysis and export above follow this window.</span><span>{spanText({ from: dates[n - 1], to: dates[n - 1] })}</span></div>
    </section>
  )
}
