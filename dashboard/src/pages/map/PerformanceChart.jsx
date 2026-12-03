import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { inr, num } from '../../api'
import { place } from './layout'

export const COLOR = { video: 'var(--series-7)', image: 'var(--series-1)', catalog: 'var(--series-8)', unknown: 'var(--text-muted)' }
const money = (v) => (v >= 100000 ? `₹${v / 100000}L` : v >= 1000 ? `₹${v / 1000}k` : `₹${v}`)

function useWidth() {
  const ref = useRef(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

function Picture({ p, metric, selected, ...rest }) {
  const { ad, cx, cy, size } = p
  const [broken, setBroken] = useState(false)
  const half = size / 2
  const clip = `ad-clip-${useId().replace(/:/g, '')}`  // unique: the hovered ad is drawn twice
  return (
    <g className={`mm-dot${selected ? ' selected' : ''}`} {...rest}>
      <clipPath id={clip}><rect x={cx - half} y={cy - half} width={size} height={size} rx={6} /></clipPath>
      <rect x={cx - half} y={cy - half} width={size} height={size} rx={6} fill="var(--surface-2)" />
      {ad.image && !broken ? <image href={ad.image} x={cx - half} y={cy - half} width={size} height={size} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} onError={() => setBroken(true)} />
        : <text x={cx} y={cy + 4} textAnchor="middle" className="mm-letter">{ad.name.slice(0, 2).toUpperCase()}</text>}
      <rect className="mm-ring" x={cx - half} y={cy - half} width={size} height={size} rx={6} fill="none" stroke={COLOR[ad.type]} />
    </g>
  )
}

/** Each ad's picture at its spend (across) and results (up). Hover to bring one forward, click to open it. */
export default function PerformanceChart({ ads, metric, yName, best, selected, onSelect, types }) {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState(null)
  const height = width && width < 520 ? 440 : 520
  const map = useMemo(() => (width && ads.length ? place(ads, metric, width, height) : null), [ads, metric, width, height])
  useEffect(() => setHover(null), [map])
  const shown = map?.points.find((p) => p.ad.ad_id === hover)
  const leader = map?.points.find((p) => p.ad.ad_id === best)
  const label = leader ? `#1 ${leader.ad.name.length > 28 ? `${leader.ad.name.slice(0, 28)}…` : leader.ad.name}` : ''
  const labelWidth = label.length * 6.9 + 20
  return (
    <div className="mm-chart" ref={ref} style={{ height }}>
      {map && (
        <svg width={width} height={height} role="group" aria-label={`Ads by spend and ${yName}`}>
          <rect x={map.plot.left} y={map.zeroTop} width={map.plot.right - map.plot.left} height={map.plot.bottom - map.zeroTop} className="mm-zero" />
          {map.yTicks.map((t) => <g key={t}><line x1={map.plot.left} x2={map.plot.right} y1={map.y(t)} y2={map.y(t)} className="mm-grid" /><text x={map.plot.left - 8} y={map.y(t) + 4} textAnchor="end" className="mm-tick">{num(t)}</text></g>)}
          <text x={map.plot.left - 8} y={map.zeroMid + 4} textAnchor="end" className="mm-tick">0</text>
          {map.xTicks.map((t) => <g key={t}><line x1={map.x(t)} x2={map.x(t)} y1={map.plot.top} y2={map.plot.bottom} className="mm-grid" /><text x={map.x(t)} y={map.plot.bottom + 18} textAnchor="middle" className="mm-tick">{money(t)}</text></g>)}
          {map.points.map((p) => (
            <Picture key={p.ad.ad_id} p={p} metric={metric} selected={selected === p.ad.ad_id} tabIndex={0} role="button"
              aria-label={`${p.ad.name}: spend ${inr(p.ad.spend)}, ${num(p.ad[metric])} ${yName}`}
              onMouseEnter={() => setHover(p.ad.ad_id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(p.ad.ad_id)} onBlur={() => setHover(null)}
              onClick={() => onSelect(p.ad.ad_id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p.ad.ad_id) } }} />
          ))}
          {shown && <g pointerEvents="none"><Picture p={{ ...shown, size: shown.size + 10 }} metric={metric} selected /></g>}
          {leader && !shown && (
            <g pointerEvents="none" className="mm-leader">
              {(() => {
                const lx = Math.min(Math.max(leader.cx - labelWidth + 16, map.plot.left), map.plot.right - labelWidth)
                const ly = Math.max(2, leader.cy - leader.size / 2 - 30)
                return <><rect x={lx} y={ly} width={labelWidth} height={22} rx={11} /><text x={lx + labelWidth / 2} y={ly + 15} textAnchor="middle">{label}</text></>
              })()}
            </g>
          )}
        </svg>
      )}
      {shown && (
        <div className="mm-tip" role="tooltip" style={{ left: Math.min(Math.max(shown.cx - 130, 4), width - 264), top: shown.cy > height / 2 ? undefined : shown.cy + shown.size / 2 + 12, bottom: shown.cy > height / 2 ? height - shown.cy + shown.size / 2 + 12 : undefined }}>
          <b>{shown.ad.name}</b>
          <span>{types[shown.ad.type]} · {shown.ad.campaign}</span>
          <dl>
            <dt>Spend</dt><dd>{shown.ad.spend < 10 ? `₹${shown.ad.spend.toFixed(2)}` : inr(shown.ad.spend)}</dd>
            <dt>{yName}</dt><dd>{num(shown.ad[metric])}</dd>
            <dt>Cost per one</dt><dd>{shown.ad[metric] ? inr(shown.ad.spend / shown.ad[metric]) : '–'}</dd>
            <dt>Return on spend</dt><dd>{shown.ad.spend ? `${((metric === 'orders' || metric === 'carts' ? shown.ad.revenue : shown.ad.value) / shown.ad.spend).toFixed(2)}×` : '–'}</dd>
          </dl>
        </div>
      )}
    </div>
  )
}
