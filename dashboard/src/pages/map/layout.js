/** Where each ad's picture goes on the performance map: one measure across, one up, on the log or the linear scale.
 *  Log: both go up by powers of ten; counts and costs have a separate row at the bottom for ads with none (or nothing to divide by);
 *  rates and returns always go up a linear scale from zero.
 *  Linear: both start at zero in even steps; only costs keep the separate row (an ad with no result has no cost).
 *  Pictures that would sit on each other are spread up and down a little (very little on the linear scale, where the true spot matters). */

const steps = [1, 2, 5]
/** Round numbers 1, 2, 5, 10, 20 ... (or only the powers of ten) from `lo` to `hi`. */
export const logTicks = (lo, hi, all = false) => {
  const out = []
  for (let p = Math.pow(10, Math.floor(Math.log10(lo))); p <= hi * 1.0001; p *= 10) {
    for (const s of all ? steps : [1]) if (p * s >= lo * 0.999 && p * s <= hi * 1.0001) out.push(Number((p * s).toPrecision(6)))
  }
  return out
}
const niceUp = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); return p * ([1, 2, 5, 10].find((s) => p * s >= v * 0.999) || 10) }
const niceDown = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); return p * ([5, 2, 1].find((s) => p * s <= v * 1.001) || 1) }

/** Five or six even steps from zero to just above `max`. */
export const linearTicks = (max, whole = false) => {
  const raw = (max || 1) / 5
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const even = p * [1, 2, 2.5, 5, 10].find((s) => p * s >= raw * 0.999)
  const step = whole ? Math.max(1, Math.ceil(even - 1e-9)) : even  // counts go in whole numbers
  return Array.from({ length: Math.ceil((max || 1) / step - 1e-9) + 1 }, (_, i) => Number((i * step).toPrecision(6)))
}

export function place(ads, metric, axisX, width, height, scaleName = 'log') {
  const pad = { left: 62, right: 18, top: 58, bottom: 30 }
  const even = scaleName === 'linear'  // chosen by the user, for both axes
  const linear = metric.kind === 'rate' || metric.kind === 'ratio' || (even && metric.kind === 'count')  // the up axis starts at zero
  const w = Math.max(200, width - pad.left - pad.right)
  const spends = ads.map((a) => a.spend)
  const biggest = Math.max(...spends)
  const scale = width < 520 ? 0.75 : 1
  const sizeOf = (a) => (18 + 30 * Math.sqrt(a.spend / biggest)) * scale
  // the row for ads with none: not on a normal scale (zero is on the axis there), and only when some ad belongs in it
  const isNone = (v) => !linear && (v == null || (!even && v <= 0))
  const zeroBand = ads.some((a) => isNone(metric.value(a))) ? Math.min(140, height * 0.3) : 0
  const h = height - pad.top - pad.bottom - zeroBand - (linear || (even && !zeroBand) ? 26 : 0)
  const floor = pad.top + h  // the bottom of the scale; on a normal scale pictures at zero straddle it

  const xs = ads.map((a) => a[axisX.id] || 0)
  const x0 = niceDown(Math.max(1, Math.min(...xs)))
  const x1 = niceUp(Math.max(x0 * 10, ...xs))
  const inset = 28  // so a picture at the lowest value does not cover the numbers of the up axis
  const evenX = even ? linearTicks(Math.max(0, ...xs), axisX.id !== 'spend') : null
  const across = even ? (v) => Math.max(v, 0) / evenX[evenX.length - 1] : (v) => Math.log10(Math.max(v, x0) / x0) / Math.log10(x1 / x0)
  const x = (v) => pad.left + inset + across(v) * (w - inset - 24)

  const shown = ads.map((a) => metric.value(a)).filter((v) => v != null && (linear || even || v > 0))
  let y
  let yTicks
  if (linear || even) {
    yTicks = linearTicks(Math.max(0, ...shown), metric.kind === 'count')
    const top = yTicks[yTicks.length - 1]
    const lift = zeroBand ? 26 : 0  // above the row of none, so zero is not mistaken for it
    y = (v) => floor - lift - (Math.max(v, 0) / top) * (h - lift)
  } else {
    const lo = shown.length ? niceDown(Math.min(...shown)) : 1
    const top = niceUp(Math.max(lo * 10, ...shown))
    const lift = zeroBand ? Math.min(46, h * 0.14) : 26  // the lowest value sits clearly above the row of none
    y = (v) => floor - lift - (Math.log10(Math.max(v, lo) / lo) / Math.log10(top / lo)) * (h - lift)
    yTicks = logTicks(lo, top, top / lo <= 1000)
  }
  const zeroMid = floor + zeroBand / 2

  const placed = []
  // the biggest spenders first: they keep the true spot, the small ones move around them
  for (const ad of [...ads].sort((a, b) => b.spend - a.spend)) {
    const size = sizeOf(ad)
    const value = metric.value(ad)
    const none = isNone(value)
    const cx = x(ad[axisX.id] || 0)
    const base = none ? zeroMid : y(value)
    const room = none ? Math.max(0, (zeroBand - size) / 2) : even ? 8 : linear ? 24 : 34
    const allowed = (cy) => cy - size / 2 >= 32 && (none || linear || !zeroBand || cy + size / 2 <= floor - 2)  // room above for the #1 label, and never into the row of ads without a result
    let best = { cy: none || linear || !zeroBand ? base : Math.min(base, floor - size / 2 - 2), hit: Infinity }
    for (let i = 0; i < 40; i += 1) {
      const dy = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 7
      if (Math.abs(dy) > room) continue
      const cy = base + dy
      if (!allowed(cy) || (linear && cy + size / 2 > height - pad.bottom)) continue
      const hit = placed.reduce((sum, p) => sum + Math.max(0, (size + p.size) / 2 * 0.92 - Math.abs(p.cx - cx)) * Math.max(0, (size + p.size) / 2 * 0.92 - Math.abs(p.cy - cy)), 0)
      if (hit < best.hit) best = { cy, hit }
      if (!hit) break
    }
    placed.push({ ad, cx, cy: best.cy, size, none })
  }
  return {
    points: placed,  // drawn in this order, so small pictures lie on top of big ones and stay clickable
    x, y, linear, zeroBand, zeroTop: floor, zeroMid, plot: { left: pad.left, right: pad.left + w, top: pad.top, bottom: height - pad.bottom },
    xTicks: evenX || logTicks(x0, x1, x1 / x0 < 100), yTicks,
  }
}
