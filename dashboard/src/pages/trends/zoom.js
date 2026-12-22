/** The zoom slider's arithmetic on the Ad trends tab: which days of the loaded period are in view, and how dragging changes that.
 *  Pure functions with no imports (trends.test.js). A range is [first, last] as indexes into the list of loaded days, both included. */

/** The fewest days a zoom may show: two or three points are all a line needs to be a line. */
export const MIN_ZOOM = 3

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))

/** The indexes in view for a saved zoom `{ from, to }` (dates), or all days when there is none or it no longer fits the loaded days. */
export function indexRange(dates, zoom) {
  const all = [0, Math.max(0, dates.length - 1)]
  if (!zoom || !dates.length) return all
  const a = dates.findIndex((d) => d >= zoom.from)
  let b = -1
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= zoom.to) { b = i; break }
  if (a < 0 || b < a) return all
  return [a, b]
}

/** The saved form of a range: null when it is every day (nothing is zoomed). */
export const zoomOf = (dates, [a, b]) => (a <= 0 && b >= dates.length - 1 ? null : { from: dates[a], to: dates[b] })

/** A drag of `delta` days on the left handle, the right handle, or the whole window ('move'). The window keeps at least MIN_ZOOM days and stays inside 0..n-1. */
export function dragRange(mode, [a, b], delta, n) {
  const min = Math.min(MIN_ZOOM, n)
  if (mode === 'move') { const s = clamp(delta, -a, n - 1 - b); return [a + s, b + s] }
  if (mode === 'left') return [clamp(a + delta, 0, b - min + 1), b]
  return [a, clamp(b + delta, a + min - 1, n - 1)]
}

/** Click on the track at day index `at`: the window moves to be centred there (the same width). */
export function centreOn(at, [a, b], n) {
  return dragRange('move', [a, b], at - Math.round((a + b) / 2), n)
}
