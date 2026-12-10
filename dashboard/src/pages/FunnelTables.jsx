import { num, pct } from '../api'
import { Card, Chips, ExportBtn, Table } from '../ui'

const share = (a, b) => (b ? a / b : 0)
const part = (a, b) => pct(share(a, b), 1)

/** A count that opens its sessions. */
const Open = ({ n, onClick }) => (n ? <button type="button" className="row-btn" onClick={(e) => { e.stopPropagation(); onClick() }} title="Open these sessions">{num(n)}</button> : <span className="muted">0</span>)

/** Shopper flow as tables: the purchase steps, then the events and the drop-off of the chosen step.
 *  `see(did, not)` opens the sessions of whole steps; `line(i, group)` opens one line of a step. */
export default function FunnelTables({ data, chosen, onChoose, mode, find, see, line, stepFlags }) {
  const i = chosen >= 0 && chosen < data.steps.length ? chosen : 0
  const step = data.steps[i]
  const top = data.steps[0].reached
  const funnel = [
    ...data.steps.map((x, n) => ({ ...x, n, name: x.from })),
    { n: data.steps.length, name: 'Placed an order', reached: data.ordered },
  ]
  const last = (r) => r.continued === undefined  // the order row has no step after it

  // one row per event, with both groups side by side
  const count = (a) => (mode === 'first' ? a.next : a.did)
  const events = new Map()
  const put = (list, key) => list.forEach((a) => {
    if (!count(a)) return
    const row = events.get(a.action) || { name: a.action, went: 0, dropped: 0 }
    row[key] = count(a)
    events.set(a.action, row)
  })
  put(step.went_actions, 'went')
  put(step.actions, 'dropped')
  const rows = [...events.values()].filter((r) => r.name.toLowerCase().includes(find)).sort((a, b) => b.went + b.dropped - (a.went + a.dropped))
  if (!find && (step.straight || step.left)) rows.unshift({ name: 'No other action', none: true, went: step.straight, dropped: step.left })
  const open = (group, r) => () => line(i, group)(r.none ? 'none' : mode === 'first' ? 'first' : 'did', r.none ? '' : r.name,
    r.none ? (group === 'went' ? 'went straight on' : 'left with no further action') : `did “${r.name}” ${mode === 'first' ? 'first' : 'at some point'}`)

  const splits = [
    ['Last page of their visit', 'Last page', 'exit', 'shopper-flow-last-page', step.exits.map((x) => ({ name: x.page, key: x.key, dropped: x.sessions })), (r) => `visit ended on page type ${r.key}`],
    ['Drop-off by channel', 'Channel', 'channel', 'shopper-flow-channel', step.by_channel, (r) => `channel ${r.name}`],
    ['Drop-off by device', 'Device', 'device', 'shopper-flow-device', step.by_device, (r) => `device ${r.name}`],
  ]

  return (
    <>
      <Card title="Purchase funnel" sub="select a row to see what those shoppers did"
        right={<ExportBtn name="shopper-flow-funnel" rows={funnel} fields={[['Step', 'name'], ['Sessions', 'reached'], ['% of all', (r) => part(r.reached, top)], ['Went on', 'continued'], ['% went on', (r) => (last(r) ? '' : part(r.continued, r.reached))], ['Dropped', 'dropped'], ['% dropped', (r) => (last(r) ? '' : part(r.dropped, r.reached))]]} />}>
        <Table id="flow.funnel" rows={funnel} rowClass={(r) => (r.n === i ? 'key-row' : '')} onRow={(r) => (last(r) ? see(['order']) : onChoose(r.n))} cols={[
          { label: 'Step', render: (r) => <b>{r.name}</b> },
          { label: 'Sessions', num: true, render: (r) => num(r.reached) },
          { label: '% of all', num: true, render: (r) => part(r.reached, top) },
          { label: 'Went on', num: true, render: (r) => (last(r) ? '–' : <Open n={r.continued} onClick={() => see([stepFlags[r.n], stepFlags[r.n + 1]])} />) },
          { label: '% went on', num: true, render: (r) => (last(r) ? '–' : part(r.continued, r.reached)) },
          { label: 'Dropped', num: true, render: (r) => (last(r) ? '–' : <Open n={r.dropped} onClick={() => see([stepFlags[r.n]], [stepFlags[r.n + 1]])} />) },
          { label: '% dropped', num: true, render: (r) => (last(r) ? '–' : part(r.dropped, r.reached)) },
        ]} />
      </Card>

      <div className="chip-row"><span className="muted">Step</span>
        <Chips value={i} onChange={onChoose} options={data.steps.map((x, n) => ({ value: n, label: `${x.from} → ${x.to}` }))} />
      </div>

      <Card title={`What they did after “${step.from}”`} sub={`${mode === 'first' ? 'The first thing done' : 'Everything done'} by the ${num(step.continued)} sessions that went on to “${step.to}” and the ${num(step.dropped)} that dropped`}
        right={<ExportBtn name="shopper-flow-events" rows={rows} fields={[['Step', () => `${step.from} → ${step.to}`], ['Event', 'name'], ['Went on sessions', 'went'], ['% of went on', (r) => part(r.went, step.continued)], ['Dropped sessions', 'dropped'], ['% of dropped', (r) => part(r.dropped, step.dropped)]]} />}>
        <Table key={i} id="flow.events" rows={rows} scroll empty={find ? `No event here matches “${find}”.` : 'No events here.'} cols={[
          { label: 'Event', sortBy: 'name', render: (r) => (r.none ? <span className="muted">{r.name}</span> : r.name) },
          { label: 'Went on sessions', num: true, sortBy: 'went', render: (r) => <Open n={r.went} onClick={open('went', r)} /> },
          { label: '% of went on', num: true, sortBy: (r) => r.went, render: (r) => part(r.went, step.continued) },
          { label: 'Dropped sessions', num: true, sortBy: 'dropped', render: (r) => <Open n={r.dropped} onClick={open('dropped', r)} /> },
          { label: '% of dropped', num: true, sortBy: (r) => r.dropped, render: (r) => part(r.dropped, step.dropped) },
        ]} />
      </Card>

      {step.dropped > 0 && splits.map(([title, label, kind, file, list, what]) => {
        const exit = kind === 'exit'  // a last page is a share of everyone who dropped; a channel or device has its own drop rate
        const base = (r) => (exit ? step.dropped : r.reached)
        return (
          <Card key={kind} title={title} sub={`after “${step.from}”`}
            right={<ExportBtn name={file} rows={list} fields={[[label, 'name'], ...(exit ? [] : [['Reached', 'reached']]), ['Dropped', 'dropped'], [exit ? '% of dropped' : '% dropped', (r) => part(r.dropped, base(r))]]} />}>
            <Table id={`flow.${kind}`} rows={list} cols={[
              { label, sortBy: 'name', render: (r) => r.name },
              ...(exit ? [] : [{ label: 'Reached', num: true, sortBy: 'reached', render: (r) => num(r.reached) }]),
              { label: 'Dropped', num: true, sortBy: 'dropped', render: (r) => <Open n={r.dropped} onClick={() => line(i, 'dropped')(kind, r.key ?? r.name, what(r))} /> },
              { label: exit ? '% of dropped' : '% dropped', num: true, sortBy: (r) => share(r.dropped, base(r)), render: (r) => part(r.dropped, base(r)) },
            ]} />
          </Card>
        )
      })}
    </>
  )
}
