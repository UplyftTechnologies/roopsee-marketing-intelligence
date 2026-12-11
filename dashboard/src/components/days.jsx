import { useEffect, useState } from 'react'

// Calendar days and times in India, whatever time zone this computer is in. A day is a 'YYYY-MM-DD' text.
const IST_MS = 5.5 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000
const FIRST_DAY = '2025-01-01'

export const istDay = (t) => new Date(new Date(t).getTime() + IST_MS).toISOString().slice(0, 10)
export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
export const minuteOfDay = (t) => Math.floor(((new Date(t).getTime() + IST_MS) % DAY_MS) / 60000)
export const hour12 = (h) => `${h % 12 || 12}`
export const half = (h) => (h % 24 < 12 ? 'am' : 'pm')
export const clock = (m) => `${hour12(Math.floor(m / 60))}:${String(m % 60).padStart(2, '0')} ${half(Math.floor(m / 60))}`

/** "Today, Fri, 11 Dec", or "Tue, 8 Dec" (with the year when it is not this one). */
export const dayName = (d, today) => {
  const year = d.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }
  const label = new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', ...year })
  return d === today ? `Today, ${label}` : label
}

/** A date box that reports only a complete date in range, so a half-typed year stays in the box. `clear`: empty it again after a pick. */
export function DayInput({ value, max, onPick, label, clear }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <input type="date" className="field" aria-label={label} min={FIRST_DAY} max={max} value={draft}
      onChange={(e) => {
        const v = e.target.value
        setDraft(v)
        if (v >= FIRST_DAY && v <= max) { onPick(v); if (clear) setDraft('') }
      }}
      onBlur={() => setDraft(value)} />
  )
}
