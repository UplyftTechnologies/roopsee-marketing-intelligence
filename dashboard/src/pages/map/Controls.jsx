import { useState } from 'react'
import { num } from '../../api'
import Icon from '../../components/Icon'
import Popover from '../../components/Popover'
import MultiSelect, { FilterTags } from '../../components/MultiSelect'
import { GROUPS, METRICS, QUICK, X_AXES, explain } from './metrics'

const Source = ({ metric }) => <em className={`mm-src${metric.source === 'Meta' ? '' : ' own'}`}>{metric.source === 'Meta' ? 'Meta' : 'Yours'}</em>

/** Every measure, grouped, with a box to find one by name. */
function MeasureList({ current, onPick }) {
  const [find, setFind] = useState('')
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = METRICS.filter((m) => words.every((w) => `${m.label} ${m.group} ${m.source === 'Meta' ? 'meta' : 'yours your tracking'}`.toLowerCase().includes(w)))
  return (
    <>
      <input className="field mm-find" type="search" placeholder="Find a measure, for example quiz, cost, checkout…" aria-label="Find a measure" value={find} onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && found.length) { e.preventDefault(); onPick(found[0].id) } }} />
      <div className="mm-groups">
        {GROUPS.map((g) => {
          const mine = found.filter((m) => m.group === g)
          return mine.length ? (
            <div key={g} className="mm-opts" role="group" aria-label={g}>
              <h5>{g}</h5>
              {mine.map((m) => <button key={m.id} type="button" data-measure={m.id} className={`mm-opt${m.id === current ? ' on' : ''}`} aria-pressed={m.id === current} onClick={() => onPick(m.id)}><span>{m.label}</span><Source metric={m} /></button>)}
            </div>
          ) : null
        })}
      </div>
      {!found.length && <div className="muted" style={{ padding: 8 }}>No measure matches “{find}”.</div>}
    </>
  )
}

/** A number typed into a pill, with words around it. */
const NumberPill = ({ before, after, label, value, placeholder, onChange, step }) => (
  <label className={`mm-num${value !== '' && value !== undefined ? ' on' : ''}`}>
    <span>{before}</span>
    <input type="number" min="0" step={step} inputMode="numeric" value={value ?? ''} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)} />
    {after && <span>{after}</span>}
  </label>
)

/** The top of the performance map: first what to compare, then which ads. */
export default function Controls({ metric, axisX, scale, onMetric, onAxis, onScale, campaign, adset, minSpend, onMinSpend, sample, active, onActive, shown, all, tags, onClearTags, onReset }) {
  const quick = QUICK.some(([id]) => id === metric.id)
  return (
    <section className="card mm-controls" aria-label="Map controls">
      <div className="mm-row">
        <span className="mm-row-name">Show</span>
        <div className="mm-measure">
          <div className="mm-tabs" role="group" aria-label="Common measures">
            {QUICK.map(([id, label]) => <button key={id} type="button" className={metric.id === id ? 'on' : ''} aria-pressed={metric.id === id} onClick={() => onMetric(id)}>{label}</button>)}
          </div>
          <div className="mm-pair">
            <div className="mm-axis mm-picker">
              <span aria-hidden="true">Y axis</span>
              <Popover label="Choose a measure" trigger={({ open, toggle }) => (
                <button type="button" className={`mm-pick${quick ? '' : ' on'}`} aria-expanded={open} aria-label={`Y axis: ${metric.label}`} title={`${metric.label}: choose from all ${METRICS.length} measures`} onClick={toggle}>
                  <b>{metric.label}</b><Source metric={metric} /><Icon name="chevron" size={13} />
                </button>
              )}>
                {(close) => <MeasureList current={metric.id} onPick={(id) => { onMetric(id); close() }} />}
              </Popover>
            </div>
            <div className="mm-axis">
              <span aria-hidden="true">X axis</span>
              <Popover label="Across axis" align="right" width={230} trigger={({ open, toggle }) => (
                <button type="button" className="mm-pick" aria-expanded={open} aria-label={`X axis: ${axisX.label}`} onClick={toggle}><b>{axisX.label}</b><Icon name="chevron" size={13} /></button>
              )}>
                {(close) => X_AXES.map((a) => <button key={a.id} type="button" data-axis={a.id} className={`pop-item${a.id === axisX.id ? ' on' : ''}`} onClick={() => { onAxis(a.id); close() }}>{a.label}</button>)}
              </Popover>
            </div>
          </div>
          <div className="mm-axis mm-scale">
            <span aria-hidden="true">Scale</span>
            <div className="mm-tabs" role="group" aria-label="Scale of both axes">
              {[['linear', 'Linear', 'Even steps from zero on both axes. Small ads bunch together.'], ['log', 'Log', 'Powers of ten, so small and big ads are all readable. Rates and returns are always linear.']].map(([id, label, title]) => (
                <button key={id} type="button" title={title} className={scale === id ? 'on' : ''} aria-pressed={scale === id} onClick={() => onScale(id)}>{label}</button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className="mm-explain"><Source metric={metric} /> {explain(metric)}</p>
      <div className="mm-row mm-which">
        <span className="mm-row-name">Ads</span>
        <div className="mm-filters">
          <MultiSelect label="Campaign" {...campaign} />
          <MultiSelect label="Ad set" {...adset} />
          <NumberPill before="Spent at least ₹" label="Minimum spend" value={minSpend} placeholder="0" step="any" onChange={onMinSpend} />
          {sample && <NumberPill before="At least" after={sample.name} label={`Minimum ${sample.name}`} value={sample.value} placeholder={String(sample.usual)} onChange={sample.onChange} />}
          <button type="button" role="switch" aria-checked={active} className="mm-switch" onClick={() => onActive(!active)}><i />Active only</button>
          {onReset && <button type="button" className="mm-reset" onClick={onReset}>Reset</button>}
        </div>
        <span className="mm-count" aria-live="polite"><b>{num(shown)}</b> of {num(all)} ads</span>
      </div>
      <FilterTags items={tags} onClear={onClearTags} />
    </section>
  )
}
