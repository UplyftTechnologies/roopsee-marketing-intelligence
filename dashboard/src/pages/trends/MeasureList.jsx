import { useState } from 'react'
import { TREND_GROUPS } from './metrics'

/** "Meta" or "Yours": where a measure's numbers come from. */
export const Source = ({ metric }) => <em className={`mm-src${metric.source === 'Meta' ? '' : ' own'}`}>{metric.source === 'Meta' ? 'Meta' : 'Yours'}</em>

/** Every measure, grouped, with a box to find one by name. */
export default function MeasureList({ metrics, current, onPick }) {
  const [find, setFind] = useState('')
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = metrics.filter((m) => words.every((w) => `${m.label} ${m.group} ${m.source === 'Meta' ? 'meta' : 'yours your tracking'}`.toLowerCase().includes(w)))
  return (
    <>
      <input className="field mm-find" type="search" placeholder="Find a measure, for example quiz, cost, checkout…" aria-label="Find a measure" value={find} onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && found.length) { e.preventDefault(); onPick(found[0].id) } }} />
      <div className="mm-groups">
        {TREND_GROUPS.map((g) => {
          const mine = found.filter((m) => m.group === g)
          return mine.length ? (
            <div key={g} className="mm-opts" role="group" aria-label={g}>
              <h5>{g}</h5>
              {mine.map((m) => <button key={m.id} type="button" className={`mm-opt${m.id === current ? ' on' : ''}`} aria-pressed={m.id === current} onClick={() => onPick(m.id)}><span>{m.label}</span><Source metric={m} /></button>)}
            </div>
          ) : null
        })}
      </div>
      {!found.length && <div className="muted" style={{ padding: 8 }}>No measure matches “{find}”.</div>}
    </>
  )
}
