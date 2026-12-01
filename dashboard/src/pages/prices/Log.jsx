import { dt, num, useApi } from '../../api'
import { Badge, Card, Loading, Table } from '../../ui'

export default function Log({ rev }) {
  const s = useApi('/prices/runs', { rev }, { scoped: false })
  return (
    <Loading state={s}>
      {(d) => (
        <>
          <Card title="Refresh runs" sub="every price refresh, of all products or of one, newest first">
            <Table id="prices-runs" rows={d.runs} empty="No run yet." cols={[
              { label: 'Started', cls: 'nw', render: (r) => dt(r.started_at) }, { label: 'Computer', cls: 'nw', render: (r) => r.host || 'this one' }, { label: 'Finished', cls: 'nw', render: (r) => (r.finished_at ? dt(r.finished_at) : '–') },
              { label: 'Products', render: (r) => (r.product ? <div className="trunc" style={{ maxWidth: 220 }} title={r.product}>{r.product}</div> : 'All') },
              { label: 'Status', render: (r) => <Badge tone={r.status === 'done' ? 'good' : r.status === 'running' ? 'warn' : 'bad'}>{r.status}</Badge> },
              { label: 'Pages read', num: true, render: (r) => num(r.summary?.ok) }, { label: 'Failed', num: true, render: (r) => num(r.summary?.failed) },
              { label: 'Note', render: (r) => <span className="muted">{r.message || ''}</span> }]} />
          </Card>
          <Card title="Why pages failed in the last run" sub="grouped by site and reason; a site that changed its pages shows here as 'layout not recognised'">
            <Table id="prices-errors" rows={d.last_errors} empty="No page failed in the last run." cols={[{ label: 'Site', key: 'site' }, { label: 'Reason', key: 'error' },
              { label: 'Pages', num: true, render: (r) => num(r.n) }, { label: 'Example', render: (r) => <a href={r.example} target="_blank" rel="noreferrer noopener" className="trunc" style={{ display: 'block', maxWidth: 360 }}>{r.example}</a> }]} />
          </Card>
        </>
      )}
    </Loading>
  )
}
