import { Fragment, useState } from 'react'
import { flushSync } from 'react-dom'
import { num, pct, useApi, useFilters, usePersisted } from '../api'
import { Card, CopyBtn, Loading, rowsToTsv } from '../ui'
import FunnelTables from './FunnelTables'

const share = (a, b) => (b ? a / b : 0)
const RAMP = ['var(--seq-250)', 'var(--seq-300)', 'var(--seq-350)', 'var(--seq-400)', 'var(--seq-500)', 'var(--seq-600)']
// the Sessions filter of each funnel step, in order (the first step is every session)
export const STEP_FLAGS = [null, 'product', 'cart', 'checkout', 'pay', 'order']
/** The Sessions page filtered to the visits that did every step in `did` and none in `not`. */
export const sessionsOf = (channel, did, not = []) => ({ has: did.filter(Boolean), lacks: not, ...(channel ? { channel } : {}) })

/** One upright bar: the figure above, the bar, its name below. The whole column opens its sessions. */
function Column({ name, top, sub, height, title, onClick, quiet }) {
  return (
    <button type="button" className={`ff-col${quiet ? ' quiet' : ''}`} onClick={onClick} title={title}>
      <span className="ff-top"><b>{top}</b><em>{sub}</em></span>
      <span className="ff-track"><i style={{ height: `${height * 100}%` }} /></span>
      <span className="ff-name">{String(name).split(/(?<=_)/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</span>  {/* long event names break after an underscore */}
    </button>
  )
}

/** "Show all" under a list that starts with its largest. */
const More = ({ all, total, onToggle }) => <button type="button" className="btn small ff-all" onClick={onToggle}>{all ? 'Show fewer' : `Show all ${num(total)} events`}</button>

const BARS = 11
const WORDS = 40

/** The events as columns, largest first. `none` (nothing else done) is not an event: it comes first, in grey. */
function Bars({ rows, total, none }) {
  const [all, setAll] = useState(false)
  const max = Math.max(none?.value || 0, rows[0]?.value || 0)  // the tallest bar fills its track, so small shares can still be compared
  const column = (r, quiet) => <Column key={r.name} quiet={quiet} name={r.name} top={num(r.value)} sub={pct(share(r.value, total), 0)} height={share(r.value, max)} title={`${r.name}: open these ${num(r.value)} sessions`} onClick={r.open} />
  if (!rows.length && !none) return <div className="muted">No events here.</div>
  return (
    <>
      <div className="ff-cols">
        {none && column(none, true)}
        {(all ? rows : rows.slice(0, BARS)).map((r) => column(r))}
      </div>
      {rows.length > BARS && <More all={all} total={rows.length} onToggle={() => setAll(!all)} />}
    </>
  )
}

/** The events as words: the more sessions, the bigger. The largest sit in the middle; each opens its sessions. */
function Cloud({ rows, total, none }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, WORDS)
  const max = shown[0]?.value || 1
  const placed = []
  shown.forEach((r, i) => (i % 2 ? placed.unshift(r) : placed.push(r)))
  return (
    <>
      {none && <button type="button" className="ff-none" onClick={none.open} title="Open these sessions">{none.name}: <b>{num(none.value)}</b> ({pct(share(none.value, total), 0)})</button>}
      {placed.length ? (
        <div className="ff-cloud">
          {placed.map((r) => {
            const size = Math.sqrt(r.value / max)  // by area, so a word twice as common does not look four times as big
            return (
              <button key={r.name} type="button" onClick={r.open} style={{ fontSize: 11 + size * 11, opacity: 0.6 + size * 0.4 }}
                title={`${r.name}: ${num(r.value)} sessions (${pct(share(r.value, total), 0)}). Select to open them.`}>{r.name}</button>
            )
          })}
        </div>
      ) : <div className="muted">No events here.</div>}
      {rows.length > WORDS && <More all={all} total={rows.length} onToggle={() => setAll(!all)} />}
    </>
  )
}

/** One group of a step (went on or dropped): how many, and the events they did. */
function Group({ tone, title, note, count, total, view, mode, find, actions, none, onOpen, see, children }) {
  const rows = actions.map((a) => ({ name: a.action, value: mode === 'first' ? a.next : a.did, open: () => see(mode === 'first' ? 'first' : 'did', a.action, `did “${a.action}” ${mode === 'first' ? 'first' : 'at some point'}`) }))
    .filter((r) => r.value && r.name.toLowerCase().includes(find)).sort((a, b) => b.value - a.value)
  const Events = view === 'cloud' ? Cloud : Bars
  return (
    <section className={`card ff-group ${tone}`}>
      <header>
        <div>
          <h3>{title} <span>{num(count)} sessions · {pct(share(count, total), 0)}</span></h3>
          <p className="muted">{note}</p>
        </div>
        <span className="chip-row">
          {rows.length > 0 && <CopyBtn getText={() => rowsToTsv(none?.value && !find ? [none, ...rows] : rows, [['Group', () => title], ['Event', 'name'], ['Sessions', 'value'], ['% of group', (r) => pct(share(r.value, count), 1)]])} />}
          <button type="button" className="btn small" onClick={onOpen} disabled={!count}>Open sessions →</button>
        </span>
      </header>
      {!count ? <div className="muted">No session here.</div> : find && !rows.length ? <div className="muted">No event here matches “{find}”.</div>
        : <Events key={`${mode} ${find}`} rows={rows} total={count} none={!find && none?.value ? none : null} />}
      {children}
    </section>
  )
}

function Split({ title, rows, total, onOpen }) {
  return (
    <div className="ff-split-chart">
      <div className="row-between" style={{ gap: 8 }}>
        <b>{title}</b>
        <CopyBtn getText={() => rowsToTsv(rows, [[title, 'name'], ...(total ? [['Sessions', 'value'], ['% of dropped', (r) => pct(share(r.value, total), 1)]]
          : [['Reached', 'reached'], ['Dropped', 'dropped'], ['% dropped', (r) => pct(share(r.dropped, r.reached), 1)]])])} />
      </div>
      <div className="ff-cols">
        {rows.map((r) => <Column key={r.name} name={r.name} top={r.top ?? pct(share(r.dropped, r.reached), 0)} sub={r.sub ?? `${num(r.dropped)} of ${num(r.reached)}`} height={total ? share(r.value, total) : share(r.dropped, r.reached)} title="Open these dropped sessions" onClick={() => onOpen(r.key ?? r.name)} />)}
      </div>
    </div>
  )
}

/** The purchase funnel as horizontal bars; between two steps, who went on (green) and who dropped (red). */
function Steps({ steps, ordered, chosen, onChoose, see, details }) {
  const top = steps[0].reached || 1
  const lost = steps.map((x) => (x.reached ? x.dropped / x.reached : 0))
  const worst = lost.indexOf(Math.max(...lost))
  const row = (name, count, colour, onClick, title, on) => (
    <button type="button" className={`ff-row${on ? ' on' : ''}`} onClick={onClick} title={title}>
      <span className="ff-label">{name}</span>
      <span className="ff-rail"><i style={{ width: `${Math.max(0.5, (count / top) * 100)}%`, background: colour }} /></span>
      <span className="ff-count"><b>{num(count)}</b><em>{pct(share(count, top), count / top < 0.1 ? 2 : 0)} of all</em></span>
    </button>
  )
  return (
    <>
      {steps.map((x, n) => (
        <Fragment key={x.from}>
          {row(x.from, x.reached, RAMP[n], (e) => onChoose(n, e.currentTarget), 'Show or hide what shoppers did after this step', n === chosen)}
          <div className={`ff-gap${n === chosen ? ' on' : ''}`}>
            {x.reached ? (
              <>
                <div className="ff-split">
                  {x.continued > 0 && <button type="button" className="go" style={{ flexGrow: x.continued }} onClick={() => see([STEP_FLAGS[n], STEP_FLAGS[n + 1]])} title={`Open the ${num(x.continued)} sessions that went on`} aria-label={`Open the ${x.continued} sessions that went on`} />}
                  {x.dropped > 0 && <button type="button" className="drop" style={{ flexGrow: x.dropped }} onClick={() => see([STEP_FLAGS[n]], [STEP_FLAGS[n + 1]])} title={`Open the ${num(x.dropped)} sessions that dropped`} aria-label={`Open the ${x.dropped} sessions that dropped`} />}
                </div>
                <div className="ff-sum">
                  <button type="button" className="go" onClick={() => see([STEP_FLAGS[n], STEP_FLAGS[n + 1]])} title="Open these sessions">✓ {num(x.continued)} went on ({pct(1 - lost[n], 0)})</button>
                  <button type="button" className="drop" onClick={() => see([STEP_FLAGS[n]], [STEP_FLAGS[n + 1]])} title="Open these sessions">✕ {num(x.dropped)} dropped ({pct(lost[n], 0)})</button>
                  {n === worst && lost[n] > 0 && <span className="ff-worst">Biggest drop</span>}
                  <button type="button" className={`btn small ff-see${n === chosen ? ' primary' : ''}`} onClick={(e) => onChoose(n, e.currentTarget)} aria-expanded={n === chosen}>{n === chosen ? 'Hide ▴' : 'What they did ▾'}</button>
                </div>
              </>
            ) : <span className="muted">No session reached “{x.from}”.</span>}
          </div>
          {n === chosen && x.reached > 0 && details(x, n)}
        </Fragment>
      ))}
      {row('Placed an order', ordered, RAMP[steps.length], () => see(['order']), 'Open these sessions', false)}
    </>
  )
}

export default function FunnelFlow({ channel, view, mode, find }) {
  const s = useApi('/funnel/flow', { channel })
  const f = useFilters()
  const [chosen, setChosen] = usePersisted('flow.step', 0)  // the open step (-1 = none), kept so coming back from Sessions shows it again
  const see = (did, not) => f.go('sessions', sessionsOf(channel, did, not))
  // opening one step closes another, which may sit above it: keep what was tapped where it was on screen
  const choose = (n, from) => {
    const before = from.getBoundingClientRect().top
    flushSync(() => setChosen(n === chosen ? -1 : n))
    window.scrollBy({ top: from.getBoundingClientRect().top - before, behavior: 'instant' })
    // opened low on the screen: bring the step up, so its details are in view without scrolling for them
    const at = from.getBoundingClientRect().top
    if (n !== chosen && at > window.innerHeight * 0.4) window.scrollBy({ top: at - 170, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  const lineOf = (step, i, group) => (kind, value, what) => f.go('sessions', {
    ...sessionsOf(channel, []),
    flow: { step: i, group, kind, value, title: `${group === 'went' ? `went from “${step.from}” to “${step.to}”` : `dropped after “${step.from}”`}: ${what}` },
  })
  const details = (step, i) => {
    const went = lineOf(step, i, 'went')
    const dropped = lineOf(step, i, 'dropped')
    const first = mode === 'first'
    return (
          <div className={`ff-inline ${view}`}>
            <div className="ff-pair">
            <Group tone="went" title={`Went on to “${step.to}”`} count={step.continued} total={step.reached} view={view} mode={mode} find={find} actions={step.went_actions} see={went}
              note={first ? `The first thing they did between “${step.from}” and “${step.to}”.` : `Everything they did between “${step.from}” and “${step.to}”.`}
              none={{ name: 'Went straight on', value: step.straight, open: () => went('none', '', 'went straight on') }}
              onOpen={() => see([STEP_FLAGS[i], STEP_FLAGS[i + 1]])} />

            <Group tone="dropped" title={`Dropped before “${step.to}”`} count={step.dropped} total={step.reached} view={view} mode={mode} find={find} actions={step.actions} see={dropped}
              note={first ? `The first thing they did after “${step.from}” instead.` : `Everything they did after “${step.from}” instead.`}
              none={{ name: 'Left with no further action', value: step.left, open: () => dropped('none', '', 'left with no further action') }}
              onOpen={() => see([STEP_FLAGS[i]], [STEP_FLAGS[i + 1]])}>
              {step.dropped > 0 && (
                <button type="button" className="ff-back" disabled={!step.came_back} onClick={() => dropped('back', '', 'ordered in another visit within 7 days')}>
                  ↩ {num(step.came_back)} of them ({pct(share(step.came_back, step.dropped), 1)}) came from someone who ordered in another visit within 7 days.
                </button>
              )}
            </Group>
            </div>

            {step.dropped > 0 && (
              <Card title="Where the dropped sessions ended, and who they were" sub="select a bar to open those sessions">
                <div className="ff-who">
                  <Split title="Last page of their visit" total={step.dropped} onOpen={(key) => dropped('exit', key, `visit ended on page type ${key}`)}
                    rows={step.exits.map((x) => ({ name: x.page, key: x.key, value: x.sessions, top: num(x.sessions), sub: pct(share(x.sessions, step.dropped), 0) }))} />
                  <Split title="Drop-off by channel" rows={step.by_channel} onOpen={(name) => dropped('channel', name, `channel ${name}`)} />
                  <Split title="Drop-off by device" rows={step.by_device} onOpen={(name) => dropped('device', name, `device ${name}`)} />
                </div>
              </Card>
            )}
          </div>
    )
  }
  return (
    <Loading state={s}>
      {(d) => (view === 'table' ? (
        <FunnelTables data={d} chosen={chosen} onChoose={setChosen} mode={mode} find={find} see={see} stepFlags={STEP_FLAGS} line={(i, group) => lineOf(d.steps[i], i, group)} />
      ) : (
        <>
          <Card title="Purchase funnel" sub="green = went on to the following step · red = did not. Select a step to see what those shoppers did."
            right={<CopyBtn getText={() => rowsToTsv([...d.steps.map((x) => ({ name: x.from, reached: x.reached, continued: x.continued, dropped: x.dropped })), { name: 'Placed an order', reached: d.ordered }],
              [['Step', 'name'], ['Sessions', 'reached'], ['Went on', 'continued'], ['Dropped', 'dropped']])} />}>
            <Steps steps={d.steps} ordered={d.ordered} chosen={chosen} onChoose={choose} see={see} details={details} />
          </Card>
          <div className="muted">“Went on” counts the sessions that reached both steps, so it can be smaller than the next step’s total.</div>
        </>
      ))}
    </Loading>
  )
}
