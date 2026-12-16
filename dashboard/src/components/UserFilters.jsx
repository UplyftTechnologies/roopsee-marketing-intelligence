import { useEffect, useRef, useState } from 'react'
import { useApi } from '../api'
import { Card, Chips } from '../ui'
import FlagRow from './FlagRow'
import MultiSelect from './MultiSelect'
import { CONTACT, DATES, DID, INTERESTS, LISTS, RANGES, REVISITS, put, setSwitch, stateOf } from './userFilterModel'
import './filters.css'

const IS_WORDS = ['Any', 'Is', 'Is not']

/** A box whose value is applied shortly after typing stops. */
function Typed({ value, onChange, clean = (v) => v, ...rest }) {
  const [text, setText] = useState(value ?? '')
  const timer = useRef(null)
  useEffect(() => { setText(value ?? ''); return () => clearTimeout(timer.current) }, [value])
  return (
    <input className="field" {...rest} value={text} onChange={(e) => {
      const next = clean(e.target.value)
      setText(next)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => onChange(next), 500)
    }} />
  )
}

/** The panel behind the "User filters" button, laid out like the Sessions filters. `onChange` takes an updater, as a state setter does. */
export default function UserFilters({ value, onChange, facets }) {
  const events = useApi('/events/names', {}, { scoped: false })
  const set = (key, v) => onChange((f) => put(f, key, v))
  const switches = (list, words) => list.map(([id, label, hint]) => <FlagRow key={id} label={label} hint={hint} words={words} state={stateOf(value, id)} onChange={(st) => onChange((f) => setSwitch(f, id, st))} />)
  const list = (key, hint) => {
    const picked = value[key] || []
    const first = facets?.[key]?.find((o) => o.value === picked[0])?.label
    return (
      <div className="flag-row" key={key} title={hint}>
        <span className={`flag-name ${picked.length ? 'on' : ''}`}>{LISTS[key]}</span>
        <MultiSelect label={LISTS[key]} text={!picked.length ? 'Any' : picked.length === 1 ? first || picked[0] : `${picked.length} chosen`} options={facets?.[key] || []} value={picked} onChange={(v) => set(key, v)} />
      </div>
    )
  }
  const account = value.account?.length === 1 ? value.account[0] : 'any'
  const range = (key, end, type, label) => (
    <Typed type={type} min={type === 'number' ? 0 : undefined} step={type === 'number' ? 'any' : undefined} aria-label={label} placeholder={type === 'number' ? end : undefined}
      value={value[key]?.[end]} onChange={(v) => onChange((f) => put(f, key, { ...f[key], [end]: v }))} />
  )
  return (
    <Card title="Filter people" sub="over each person’s whole history · for a switch choose Any (ignore it) or one side · in a list, any ticked value matches">
      <div className="filter-grid uf-panel">
        <div className="filter-group">
          <div className="filter-title">Who they are</div>
          {list('segment', 'Where the person is in the journey now')}
          <div className="flag-row">
            <span className={`flag-name ${account !== 'any' ? 'on' : ''}`}>Account</span>
            <span className="seg" role="group" aria-label="Account">
              {[['any', 'Any'], ['registered', 'Registered'], ['anonymous', 'Anonymous']].map(([k, label]) => <button key={k} type="button" className={account === k ? 'on' : ''} aria-pressed={account === k} onClick={() => set('account', k === 'any' ? [] : [k])}>{label}</button>)}
            </span>
          </div>
          {list('concern', 'Named in the skin quiz')}
          {list('age')}{list('gender')}{list('skin')}
          {switches(CONTACT, IS_WORDS)}
        </div>
        <div className="uf-stack">
        <div className="filter-group">
          <div className="filter-title">What they did</div>
          {switches(DID)}
        </div>
        <div className="filter-group">
          <div className="filter-title">Revisits</div>
          {switches(REVISITS)}
        </div>
        </div>
        <div className="filter-group">
          <div className="filter-title">Interests and behaviour</div>
          {switches(INTERESTS, IS_WORDS)}
        </div>
        <div className="uf-stack">
        <div className="filter-group">
          <div className="filter-title">Source and place</div>
          {list('channel', 'The channel of their first visit')}{list('campaign')}{list('placement', 'Had a visit from an ad shown there')}{list('state')}{list('city')}{list('device')}
          <label className="flag-row" title="Delivery pincode, or its first digits"><span className="flag-name">Pincode</span>
            <Typed inputMode="numeric" maxLength={6} aria-label="Pincode" placeholder="400001 or 40" style={{ width: 150 }} value={value.pincode} clean={(v) => v.replace(/\D/g, '')} onChange={(v) => set('pincode', v)} />
          </label>
          <label className="flag-row" title="Did this event in any visit. Pick from the list or type part of a name; separate several with commas (any of them)"><span className="flag-name">Had event</span>
            <Typed list="user-event-names" aria-label="Had event" placeholder="checked_delivery_pincode" style={{ width: 190 }} value={value.event} onChange={(v) => set('event', v.trim())} />
            <datalist id="user-event-names">{(events.data || []).map((e) => <option key={e.event_name} value={e.event_name}>{`${e.sessions} sessions`}</option>)}</datalist>
          </label>
        </div>
        <div className="filter-group">
          <div className="filter-title">Activity</div>
          {list('lastseen', 'Counted back from the latest day of data, across all time')}{list('visits')}
          {RANGES.map(([k, label]) => <div key={k} className="uf-range"><span className="flag-name">{label}</span>{range(k, 'min', 'number', `${label}, at least`)}{range(k, 'max', 'number', `${label}, at most`)}</div>)}
          {DATES.map(([k, label]) => <div key={k} className="uf-range uf-dates"><span className="flag-name">{label}</span>{range(k, 'from', 'date', `${label}, start`)}{range(k, 'to', 'date', `${label}, end`)}</div>)}
        </div>
        </div>
      </div>
      {value.has?.length > 1 && (
        <div className="chip-row" style={{ marginTop: 12 }}>
          <span className="muted" style={{ fontSize: 12 }}>With several Did / Is choices, show people who match</span>
          <Chips value={value.match || 'all'} onChange={(v) => set('match', v === 'all' ? null : v)} options={[{ value: 'all', label: 'All of them' }, { value: 'any', label: 'Any one of them' }]} />
        </div>
      )}
    </Card>
  )
}
