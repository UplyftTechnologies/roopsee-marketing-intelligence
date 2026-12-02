import { useState } from 'react'
import { num } from '../api'
import Icon from './Icon'
import Popover from './Popover'
import './filters.css'

/** A filter button that opens a list of choices with counts; several can be ticked. options = [{ value, label, n }]. */
export default function MultiSelect({ label, text, options = [], value = [], onChange }) {
  const [find, setFind] = useState('')
  const picked = new Set(value)
  const needle = find.trim().toLowerCase()
  const shown = options.filter((o) => !needle || String(o.label).toLowerCase().includes(needle))
  const toggle = (v) => onChange(picked.has(v) ? value.filter((x) => x !== v) : [...value, v])
  return (
    <Popover align="left" width={300} label={label} trigger={({ open, toggle: show }) => (
      <button type="button" className={`chip fs-btn${value.length ? ' on' : ''}`} aria-expanded={open} aria-label={text ? `${label}: ${text}` : undefined} onClick={show}>
        {text ? <span className="fs-text">{text}</span> : <>{label}{value.length ? <span className="fs-count">{value.length}</span> : null}</>}<Icon name="chevron" size={13} />
      </button>
    )}>
      <div className="fs-panel">
        {options.length > 8 && <input className="field" type="search" placeholder={`Find in ${label.toLowerCase()}…`} aria-label={`Find in ${label}`} value={find} onChange={(e) => setFind(e.target.value)} />}
        <div className="fs-list">
          {shown.map((o) => (
            <label key={o.value} className="fs-item">
              <input type="checkbox" checked={picked.has(o.value)} onChange={() => toggle(o.value)} />
              <span title={o.label}>{o.label}</span>
              {o.n != null && <small>{num(o.n)}</small>}
            </label>
          ))}
          {!shown.length && <div className="muted" style={{ padding: 6 }}>Nothing to choose.</div>}
        </div>
        {value.length > 0 && <button type="button" className="btn small" onClick={() => onChange([])}>Clear {label.toLowerCase()}</button>}
      </div>
    </Popover>
  )
}

/** The chosen values as tags that can be removed one by one. items = [{ key, label, remove }]. */
export function FilterTags({ items, onClear }) {
  if (!items.length) return null
  return (
    <div className="fs-tags" aria-label="Active filters">
      {items.map((i) => <button type="button" key={i.key} className="fs-tag" onClick={i.remove} title="Remove this filter">{i.label}<Icon name="close" size={11} /></button>)}
      <button type="button" className="fs-clear" onClick={onClear}>Clear all</button>
    </div>
  )
}
