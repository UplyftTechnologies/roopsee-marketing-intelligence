import { PRESETS, addDays, resolveRange, shiftRange, spanDays } from './series.js'
import { spanText } from './TrendChart'

/**
 * The period the Ad trends tab shows. "Page dates" follows the date range chosen at the top of the page;
 * the quick ranges end today; Custom takes any two dates. The arrows move the period back or forward by its own length.
 * tl = { mode: 'page' | '7' | '14' | '30' | '60' | '90' | 'custom', from, to }.
 */
export default function Timeline({ tl, setTl, today, pageText }) {
  const range = resolveRange(tl, today)
  const pick = (mode) => {
    if (mode === 'custom') {
      // Start from what is on screen, so Custom is a tweak of the current period rather than an empty form.
      const cur = range || { from: addDays(today, -29), to: today }
      setTl({ mode: 'custom', from: cur.from, to: cur.to })
    } else setTl({ mode })
  }
  const step = (dir) => {
    const cur = range || { from: addDays(today, -29), to: today }
    const next = shiftRange(cur, dir, today)
    setTl({ mode: 'custom', from: next.from, to: next.to })
  }
  const setDate = (key, value) => setTl({ ...tl, mode: 'custom', [key]: value })
  const days = range ? spanDays(range.from, range.to) : 0

  return (
    <div className="card tr-timeline">
      <span className="tr-timeline-label">Timeline</span>
      <span className="seg" role="group" aria-label="Period shown">
        <button type="button" className={tl.mode === 'page' ? 'on' : ''} aria-pressed={tl.mode === 'page'} onClick={() => pick('page')} title="Use the date range chosen at the top of the page">Page dates</button>
        {PRESETS.map((n) => (
          <button key={n} type="button" className={tl.mode === String(n) ? 'on' : ''} aria-pressed={tl.mode === String(n)} onClick={() => pick(String(n))} title={`The last ${n} days, up to today`}>{n}d</button>
        ))}
        <button type="button" className={tl.mode === 'custom' ? 'on' : ''} aria-pressed={tl.mode === 'custom'} onClick={() => pick('custom')}>Custom</button>
      </span>
      {tl.mode === 'custom' && (
        <span className="tr-timeline-dates">
          <input type="date" className="field" aria-label="From" value={tl.from || ''} max={today} onChange={(e) => setDate('from', e.target.value)} />
          <span className="muted">to</span>
          <input type="date" className="field" aria-label="To" value={tl.to || ''} max={today} onChange={(e) => setDate('to', e.target.value)} />
        </span>
      )}
      <span className="tr-timeline-step" role="group" aria-label="Move the period">
        <button type="button" className="btn small" onClick={() => step(-1)} aria-label="Earlier period" title="The same number of days, just before">‹</button>
        <button type="button" className="btn small" onClick={() => step(1)} disabled={Boolean(range) && range.to >= today} aria-label="Later period" title="The same number of days, just after">›</button>
      </span>
      <span className="muted tr-timeline-text">{range ? `${spanText(range)} · ${days} day${days === 1 ? '' : 's'}` : `${pageText} · set at the top of the page`}</span>
    </div>
  )
}
