import { Fragment, useState } from 'react'
import { num, pct, useApi, useFilters, usePersisted } from '../api'
import { Card, Loading } from '../ui'

const share = (a, b) => (b ? a / b : 0)
// the Sessions filter of each funnel step, in order (the first step is every session)
export const STEP_FLAGS = [null, 'product', 'cart', 'checkout', 'pay', 'order']
/** The Sessions page filtered to the visits that did every step in `did` and none in `not`. */
export const sessionsOf = (channel, did, not = []) => ({ has: did.filter(Boolean), lacks: not, ...(channel ? { channel } : {}) })

/** One upright bar: the figure above, the bar, its name below. The whole column opens its sessions. */
function Column({ name, top, sub, height, title, onClick, extra }) {
  return (
    <div className="ff-col">
      <button type="button" className="ff-colbtn" onClick={onClick} title={title}>
        <span className="ff-top"><b>{top}</b><em>{sub}</em></span>
        <span className="ff-track"><i style={{ height: `${height * 100}%` }} /></span>
        <span className="ff-name">{String(name).split(/(?<=_)/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</span>  {/* long event names break after an underscore */}
      </button>
      {extra && <button type="button" className="ff-extra" onClick={extra.open} title="Open these sessions">{extra.text}</button>}
    </div>
  )
}

const SHOWN = 12

/** A chart of columns: sessions per name, with their share of the sessions in `total`. The largest are shown; `keep` rows always are. */
function Bars({ title, rows, total, half }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return null
  const top = rows.filter((r) => !r.keep).slice(0, SHOWN)
  const visible = all ? rows : rows.filter((r) => r.keep || top.includes(r))
  return (
    <div className={`ff-chart${half ? ' half' : ''}`}>
      <b>{title}</b>
      <div className="ff-cols">
        {visible.map((r) => <Column key={r.name} name={r.name} top={num(r.value)} sub={pct(share(r.value, total), 0)} height={share(r.value, total)} title={`Open these ${num(r.value)} sessions`} onClick={r.open} extra={r.extra} />)}
      </div>
      {(all || visible.length < rows.length) && <button type="button" className="btn small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
    </div>
  )
}

function Split({ title, rows, onOpen }) {
  return (
    <div className="ff-chart half">
      <b>{title}</b>
      <div className="ff-cols">
        {rows.map((r) => <Column key={r.name} name={r.name} top={pct(share(r.dropped, r.reached), 0)} sub={`${num(r.dropped)} of ${num(r.reached)}`} height={share(r.dropped, r.reached)} title={`Open the ${num(r.dropped)} dropped sessions`} onClick={() => onOpen(r.name)} />)}
      </div>
    </div>
  )
}

const named = (actions, see) => actions.filter((a) => a.next).map((a) => ({
  name: a.action, value: a.next, open: () => see('first', a.action, `did “${a.action}” first`),
  extra: a.did > a.next ? { text: `${num(a.did)} at some point`, open: () => see('did', a.action, `did “${a.action}” at some point`) } : null,
}))

/** Between two steps: green went on, red did not. Each opens its sessions; Details shows what both groups did. */
function Link({ step, open, onToggle, onWent, onDropped, onLine }) {
  const went = share(step.continued, step.reached)
  if (!step.reached) return <div className="ff-link muted">No session reached “{step.from}”.</div>
  const dropped = (kind, value, what) => onLine('dropped', kind, value, what)
  const went_ = (kind, value, what) => onLine('went', kind, value, what)
  return (
    <div className="ff-link">
      <div className="ff-split">
        {step.continued > 0 && <button type="button" className="go" style={{ flexGrow: step.continued }} onClick={onWent} title={`Open the ${num(step.continued)} sessions that went on`} aria-label={`Open the ${step.continued} sessions that went on`} />}
        {step.dropped > 0 && <button type="button" className="drop" style={{ flexGrow: step.dropped }} onClick={onDropped} title={`Open the ${num(step.dropped)} sessions that dropped`} aria-label={`Open the ${step.dropped} sessions that dropped`} />}
      </div>
      <div className="ff-sum">
        <button type="button" className="ff-go" onClick={onWent} title="Open these sessions">✓ {num(step.continued)} went on ({pct(went, 0)})</button>
        <button type="button" className="ff-drop" onClick={onDropped} title="Open these sessions">✕ {num(step.dropped)} dropped ({pct(1 - went, 0)})</button>
        <button type="button" className={`btn small ff-more${open ? ' primary' : ''}`} onClick={onToggle} aria-expanded={open}>{open ? 'Hide details ▴' : 'View details ▾'}</button>
      </div>
      {open && step.continued > 0 && (
        <div className="ff-detail went">
          <Bars title={`First thing done on the way to “${step.to}”`} total={step.continued}
            rows={[...named(step.went_actions, went_), ...(step.straight ? [{ name: 'Went straight on', keep: true, value: step.straight, open: () => went_('none', '', 'went straight on') }] : [])].sort((a, b) => b.value - a.value)} />
          <Bars title="Done at any point before moving on" total={step.continued} rows={[...step.went_actions].sort((a, b) => b.did - a.did).map((a) => ({ name: a.action, value: a.did, open: () => went_('did', a.action, `did “${a.action}” before moving on`) }))} />
        </div>
      )}
      {open && step.dropped > 0 && (
        <div className="ff-detail">
          <Bars title="First thing the dropped sessions did next" total={step.dropped}
            rows={[...named(step.actions, dropped), ...(step.left ? [{ name: 'Left with no further action', keep: true, value: step.left, open: () => dropped('none', '', 'left with no further action') }] : [])].sort((a, b) => b.value - a.value)} />
          <Bars half title="Where their visit ended" total={step.dropped} rows={step.exits.map((x) => ({ name: x.page, value: x.sessions, open: () => dropped('exit', x.key, `visit ended on: ${x.page}`) }))} />
          <Split title="Drop-off by channel" rows={step.by_channel} onOpen={(name) => dropped('channel', name, `channel ${name}`)} />
          <Split title="Drop-off by device" rows={step.by_device} onOpen={(name) => dropped('device', name, `device ${name}`)} />
          <button type="button" className="ff-back muted" disabled={!step.came_back} onClick={() => dropped('back', '', 'ordered in another visit within 7 days')}>
            {num(step.came_back)} of the dropped sessions ({pct(share(step.came_back, step.dropped), 1)}) came from someone who ordered in another visit within 7 days.
          </button>
        </div>
      )}
    </div>
  )
}

export default function FunnelFlow({ channel, colors, ordered }) {
  const s = useApi('/funnel/flow', { channel })
  const f = useFilters()
  const see = (did, not) => f.go('sessions', sessionsOf(channel, did, not))
  const seeLine = (step, i) => (group, kind, value, what) => f.go('sessions', {
    ...sessionsOf(channel, []),
    flow: { step: i, group, kind, value, title: `${group === 'went' ? `went from “${step.from}” to “${step.to}”` : `dropped after “${step.from}”`}: ${what}` },
  })
  const [open, setOpen] = usePersisted('funnel.flow.open', null)  // kept, so coming back from Sessions shows the same details
  return (
    <Card title="Where sessions go next" sub="green = went on to the following step · red = did not. Select a bar to open those sessions, or Details to see what they did.">
      <Loading state={s}>
        {(d) => {
          const top = d.steps[0].reached || 1
          const last = d.steps[d.steps.length - 1].to
          return (
            <>
              {d.steps.map((step, i) => (
                <Fragment key={step.from}>
                  <div className="fn-row">
                    <div>{step.from}</div>
                    <div><button type="button" className="fn-bar fn-open" style={{ width: `${Math.max(0.5, (step.reached / top) * 100)}%`, background: colors[i] }} onClick={() => see([STEP_FLAGS[i]])} title="Open these sessions" aria-label={`Open the sessions: ${step.from}`} /></div>
                    <div className="fn-meta"><b style={{ color: 'var(--text-primary)' }}>{num(step.reached)}</b> sessions</div>
                  </div>
                  <Link step={step} open={open === i} onToggle={() => setOpen(open === i ? null : i)}
                    onWent={() => see([STEP_FLAGS[i], STEP_FLAGS[i + 1]])} onDropped={() => see([STEP_FLAGS[i]], [STEP_FLAGS[i + 1]])} onLine={seeLine(step, i)} />
                </Fragment>
              ))}
              <div className="fn-row">
                <div>{last}</div>
                <div><button type="button" className="fn-bar fn-open" style={{ width: `${Math.max(0.5, (ordered / top) * 100)}%`, background: colors[d.steps.length] }} onClick={() => see(['order'])} title="Open these sessions" aria-label={`Open the sessions: ${last}`} /></div>
                <div className="fn-meta"><b style={{ color: 'var(--text-primary)' }}>{num(ordered)}</b> sessions</div>
              </div>
              <div className="muted" style={{ marginTop: 6 }}>
                “Went on” counts the sessions that reached both steps. It can be smaller than the next step’s total, because some sessions reach a step without the one before it.
              </div>
            </>
          )
        }}
      </Loading>
    </Card>
  )
}
