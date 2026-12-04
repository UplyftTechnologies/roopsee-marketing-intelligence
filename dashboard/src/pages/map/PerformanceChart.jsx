import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { num } from '../../api'
import { place } from './layout'
import { METRIC, money } from './metrics'

export const COLOR = { video: 'var(--series-7)', image: 'var(--series-1)', catalog: 'var(--series-8)', unknown: 'var(--text-muted)' }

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

function Picture({ p, selected, ...rest }) {
  const { ad, cx, cy, size, none } = p
  const [broken, setBroken] = useState(false)
  const half = size / 2
  const clip = `ad-clip-${useId().replace(/:/g, '')}`  // unique: the hovered ad is drawn twice
  return (
    <g className={`mm-dot${selected ? ' selected' : ''}`} data-none={none || undefined} {...rest}>
      <clipPath id={clip}><rect x={cx - half} y={cy - half} width={size} height={size} rx={6} /></clipPath>
      <rect x={cx - half} y={cy - half} width={size} height={size} rx={6} fill="var(--surface-2)" />
      {ad.image && !broken ? <image href={ad.image} x={cx - half} y={cy - half} width={size} height={size} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} onError={() => setBroken(true)} />
        : <text x={cx} y={cy + 4} textAnchor="middle" className="mm-letter">{ad.name.slice(0, 2).toUpperCase()}</text>}
      <rect className="mm-ring" x={cx - half} y={cy - half} width={size} height={size} rx={6} fill="none" stroke={COLOR[ad.type]} />
    </g>
  )
}

/** The lines of the hover box: spend, the two axes, what the up measure is made of, and the return on spend. */
function facts(ad, metric, axisX) {
  const rows = [['Spend', money(ad.spend)]]
  if (axisX.id !== 'spend') rows.push([axisX.label, axisX.fmt(ad[axisX.id])])
  rows.push([metric.label, metric.fmt(metric.value(ad))])
  if (metric.kind === 'count') { if (metric.one) rows.push([`Cost per ${metric.one}`, money(ad[metric.id] ? ad.spend / ad[metric.id] : null)]) } else {
    for (const k of [metric.top, metric.bottom]) if (k !== 'spend') rows.push([METRIC[k]?.label || (k === 'bounced' ? 'Visits that left at once' : k), METRIC[k]?.fmt(ad[k]) ?? num(ad[k])])
  }
  const back = metric.returns || (metric.source === 'Meta' ? 'value' : 'revenue')
  if (metric.kind !== 'ratio') rows.push(['Return on spend', ad.spend ? `${(ad[back] / ad.spend).toFixed(2)}×` : '–'])
  return rows
}

/** Each ad's picture at its place on the two measures. Hover to bring one forward, click to open it. */
export default function PerformanceChart({ ads, metric, axisX, scale, best, selected, onSelect, types }) {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState(null)
  const height = width && width < 520 ? 440 : 520
  const map = useMemo(() => (width && ads.length ? place(ads, metric, axisX, width, height, scale) : null), [ads, metric, axisX, width, height, scale])
  useEffect(() => setHover(null), [map])
  const shown = map?.points.find((p) => p.ad.ad_id === hover)
  const leader = map?.points.find((p) => p.ad.ad_id === best)
  const label = leader ? `#1 ${leader.ad.name.length > 28 ? `${leader.ad.name.slice(0, 28)}…` : leader.ad.name}` : ''
  const labelWidth = label.length * 6.9 + 20
  return (
    <div className="mm-chart" ref={ref} style={{ height }}>
      {map && (
        <svg width={width} height={height} role="group" aria-label={`Ads by ${axisX.label} and ${metric.label}`}>
          {map.zeroBand > 0 && <rect x={map.plot.left} y={map.zeroTop} width={map.plot.right - map.plot.left} height={map.zeroBand} className="mm-zero" />}
          {map.yTicks.map((t) => <g key={t}><line x1={map.plot.left} x2={map.plot.right} y1={map.y(t)} y2={map.y(t)} className="mm-grid" /><text x={map.plot.left - 8} y={map.y(t) + 4} textAnchor="end" className="mm-tick">{metric.fmt(t)}</text></g>)}
          {map.zeroBand > 0 && <text x={map.plot.left - 8} y={map.zeroMid + 4} textAnchor="end" className="mm-tick mm-none">{metric.kind === 'cost' ? 'none' : '0'}</text>}
          {map.xTicks.map((t) => <g key={t}><line x1={map.x(t)} x2={map.x(t)} y1={map.plot.top} y2={map.plot.bottom} className="mm-grid" /><text x={map.x(t)} y={map.plot.bottom + 18} textAnchor="middle" className="mm-tick">{axisX.tick(t)}</text></g>)}
          {map.points.map((p) => (
            <Picture key={p.ad.ad_id} p={p} selected={selected === p.ad.ad_id} tabIndex={0} role="button"
              aria-label={`${p.ad.name}: ${axisX.label} ${axisX.fmt(p.ad[axisX.id])}, ${metric.label} ${metric.fmt(metric.value(p.ad))}`}
              onMouseEnter={() => setHover(p.ad.ad_id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(p.ad.ad_id)} onBlur={() => setHover(null)}
              onClick={() => onSelect(p.ad.ad_id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p.ad.ad_id) } }} />
          ))}
          {shown && <g pointerEvents="none"><Picture p={{ ...shown, size: shown.size + 10 }} selected /></g>}
          {leader && !shown && (
            <g pointerEvents="none" className="mm-leader">
              {(() => {
                const lx = Math.min(Math.max(leader.cx - labelWidth + 16, map.plot.left), map.plot.right - labelWidth)
                const above = leader.cy - leader.size / 2 - 30
                const ly = above < 2 ? leader.cy + leader.size / 2 + 8 : above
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
          <dl>{facts(shown.ad, metric, axisX).map(([k, v]) => [<dt key={`t${k}`}>{k}</dt>, <dd key={`d${k}`}>{v}</dd>])}</dl>
        </div>
      )}
    </div>
  )
}
