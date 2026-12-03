/** Where each ad's picture goes on the performance map: spend across (log), results up (log, with its own row for none).
 *  Pictures that would sit on each other are spread up and down within their level, so none is hidden completely. */

const steps = [1, 2, 5]
/** Round numbers 1, 2, 5, 10, 20 ... from `lo` to `hi`. */
export const logTicks = (lo, hi, all = false) => {
  const out = []
  for (let p = Math.pow(10, Math.floor(Math.log10(lo))); p <= hi * 1.0001; p *= 10) {
    for (const s of all ? steps : [1]) if (p * s >= lo * 0.999 && p * s <= hi * 1.0001) out.push(p * s)
  }
  return out
}
const niceUp = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); return p * ([1, 2, 5, 10].find((s) => p * s >= v * 0.999) || 10) }
const niceDown = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); return p * ([5, 2, 1].find((s) => p * s <= v * 1.001) || 1) }

export function place(ads, metric, width, height) {
  const pad = { left: 52, right: 18, top: 34, bottom: 30 }
  const w = Math.max(200, width - pad.left - pad.right)
  const zeroBand = Math.min(140, height * 0.3)  // the row of ads with no result yet: usually the fullest
  const h = height - pad.top - pad.bottom - zeroBand
  const spends = ads.map((a) => a.spend)
  const x0 = niceDown(Math.max(1, Math.min(...spends)))
  const x1 = niceUp(Math.max(x0 * 10, ...spends))
  const top = niceUp(Math.max(10, ...ads.map((a) => a[metric] || 0)))
  const inset = 28  // so a picture at the lowest spend does not cover the numbers of the up axis
  const x = (v) => pad.left + inset + (Math.log10(Math.max(v, x0) / x0) / Math.log10(x1 / x0)) * (w - inset - 24)
  const lift = Math.min(46, h * 0.14)  // one result sits clearly above the row of none
  const y = (v) => pad.top + h - lift - (Math.log10(Math.max(v, 1)) / Math.log10(top)) * (h - lift)
  const zeroMid = pad.top + h + zeroBand / 2
  const biggest = Math.max(...spends)
  const scale = width < 520 ? 0.75 : 1
  const placed = []
  // the biggest spenders first: they keep the true spot, the small ones move around them
  for (const ad of [...ads].sort((a, b) => b.spend - a.spend)) {
    const size = (18 + 30 * Math.sqrt(ad.spend / biggest)) * scale
    const value = ad[metric] || 0
    const cx = x(ad.spend)
    const base = value > 0 ? y(value) : zeroMid
    const room = value > 0 ? 34 : (zeroBand - size) / 2
    let best = { cy: value > 0 ? Math.min(base, pad.top + h - size / 2 - 2) : base, hit: Infinity }
    for (let i = 0; i < 40; i += 1) {
      const dy = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 7
      if (Math.abs(dy) > room) continue
      const cy = base + dy
      if (value > 0 && cy + size / 2 > pad.top + h - 2) continue  // never into the row of ads without a result
      const hit = placed.reduce((sum, p) => sum + Math.max(0, (size + p.size) / 2 * 0.92 - Math.abs(p.cx - cx)) * Math.max(0, (size + p.size) / 2 * 0.92 - Math.abs(p.cy - cy)), 0)
      if (hit < best.hit) best = { cy, hit }
      if (!hit) break
    }
    placed.push({ ad, cx, cy: best.cy, size })
  }
  return {
    points: placed,  // drawn in this order, so small pictures lie on top of big ones and stay clickable
    x, y, zeroTop: pad.top + h, zeroMid, plot: { left: pad.left, right: pad.left + w, top: pad.top, bottom: pad.top + h + zeroBand },
    xTicks: logTicks(x0, x1, x1 / x0 < 100), yTicks: logTicks(1, top, top <= 100),
  }
}
