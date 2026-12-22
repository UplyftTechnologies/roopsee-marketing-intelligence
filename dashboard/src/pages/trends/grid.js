/** Small rules of the "Every measure over time" grid. Pure functions with no imports (trends.test.js). */

/** A measure with nothing to show for the period: a count of zero, or a rate or cost with nothing to divide by.
 *  Reach is never "empty": it has no figure for a whole period (it is read day by day), which is not the same as having no data. */
export function isEmptyMeasure(m, v) {
  if (m.dailyOnly) return false
  if (v == null || Number.isNaN(v)) return true
  return m.kind === 'count' && v === 0
}

/** Every word typed must be found in the name, the group, or who it comes from ("meta", "yours", "tracking"). */
export function matchesFind(m, find) {
  const words = (find || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const text = `${m.label} ${m.group} ${m.source === 'Meta' ? 'meta' : 'yours your tracking'}`.toLowerCase()
  return words.every((w) => text.includes(w))
}

/** The measures that changed by 2% or more (the same threshold as the arrow), the biggest change first. items = [{ m, v, c }], c = the change of changeOf or null. */
export const rankByChange = (items) => items
  .filter((x) => x.c && x.c.ok && x.c.rel != null && Math.abs(x.c.rel) >= 0.02)
  .sort((a, b) => Math.abs(b.c.rel) - Math.abs(a.c.rel))
