import { useEffect, useMemo, useState } from 'react'
import { dt, inr, num, pct, useApi, useFilters, usePageOffset, usePersisted } from '../api'
import { Badge, Card, Chips, ExportBtn, Loading, Pager, Search, Table, nextSort } from '../ui'
import BulkExclude from '../components/BulkExclude'
import ShareLink from '../components/ShareLink'
import UserFilters from '../components/UserFilters'
import { addFilter, applyView, isView, labelFilter, put, tagsOf, upgrade } from '../components/userFilterModel'
import '../components/filters.css'
import { UntrackedNote } from '../components/RevenueNotes'

const TONE = { 'Repeat buyer': 'good', Buyer: 'good', 'Abandoned checkout': 'serious', 'Cart, no checkout': 'warn', 'Quiz done, no cart': 'warn' }
const TEXT_SORTS = ['name', 'email', 'city', 'segment', 'first_channel']

export default function Users() {
  const f = useFilters()
  const sh = f.prefill?.share || null  // opened from a shared link
  const drill = f.prefill?.filters || null  // opened by clicking a label somewhere else: just that
  const fresh = !!(sh || drill)
  const [search, setSearch] = usePersisted('users.search', sh?.search ?? '', fresh)
  const [saved, setChosen] = usePersisted('users.filters', drill ?? (sh ? upgrade(sh.filters, sh.preset, sh.segment) : {}), fresh)
  const [only, setOnly] = usePersisted('users.only', sh?.only ?? 'counted', fresh)
  const [panel, setPanel] = usePersisted('users.panel', false)
  const [sort, setSort] = usePersisted('users.sort', sh?.sort ?? { key: 'last_seen', dir: 'desc' }, !!sh)
  const [sel, setSel] = useState(new Set())
  const [limit, setLimit] = usePersisted('users.limit', 50)
  const chosen = useMemo(() => upgrade(saved), [saved])
  const change = (next) => setChosen((x) => (typeof next === 'function' ? next(upgrade(x)) : next))
  const narrow = Object.keys(chosen).length ? JSON.stringify(chosen) : undefined
  const scope = { search: search || undefined, filters: narrow, only_excluded: only === 'excluded' || undefined }
  const counts = useApi('/users/counts', scope)
  const facets = useApi('/users/facets', scope)
  const filters = { ...scope, sort: sort.key, direction: sort.dir, limit }
  const [offset, setOffset] = usePageOffset('users', [filters, f.from, f.to, f.includeExcluded])
  const s = useApi('/users', { ...filters, offset })
  useEffect(() => { setSel(new Set()) }, [search, narrow, only, sort, limit])
  const tags = tagsOf(chosen, facets.data)
  const cameBack = facets.data?.cameback || []
  const cameBackTotal = cameBack.reduce((n, o) => n + o.n, 0)
  const nFilters = tags.length
  const clearAll = () => { change({}); setSearch(''); setOnly('counted') }
  const pick = (patch) => (e) => { e.stopPropagation(); change((x) => addFilter(x, patch)) }  // a label in the table narrows to it
  const labelButton = (patch, title, children) => <button type="button" className="label-btn" title={title} onClick={pick(patch)} onKeyDown={(e) => e.stopPropagation()}>{children}</button>
  const toggle = (id) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = (ids, on) => setSel((p) => { const n = new Set(p); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n })

  return (
    <>
      <div className="chip-row">
        <Search value={search} onChange={setSearch} placeholder="Search name, phone, email, city, id…" />
        <Chips value={only} onChange={setOnly} options={[{ value: 'counted', label: 'Normal view' }, { value: 'excluded', label: 'Only hidden (excluded)' }]} />
        <button type="button" className={`btn ${nFilters ? 'primary' : ''}`} aria-expanded={panel} onClick={() => setPanel(!panel)}>
          User filters{nFilters ? ` · ${nFilters}` : ''} {panel ? '▴' : '▾'}
        </button>
        {(nFilters > 0 || search || only === 'excluded') && <button type="button" className="btn" onClick={clearAll}>Clear all</button>}
        <ShareLink tab="users" state={{ search, filters: chosen, only, sort }} />
      </div>
      <div className="chip-row uf-views" role="group" aria-label="Quick views">
        <span className="muted" style={{ fontSize: 12 }}>Quick views</span>
        {(counts.data?.views || []).map((v) => (
          <button key={v.id} type="button" className={`chip ${isView(chosen, v.set) ? 'on' : ''}`} aria-pressed={isView(chosen, v.set)} onClick={() => change((x) => applyView(x, v.set))}>
            {v.label} ({num(v.count)})
          </button>
        ))}
      </div>
      {cameBack.length > 0 && (
        <div className="chip-row uf-views" role="group" aria-label="Came back after">
          <span className="muted" style={{ fontSize: 12 }} title="How long a person took to come back the first time, from the end of their first visit to the start of the next. A new visit starts after 30 idle minutes. Uses their whole history, not only the dates at the top.">Came back after</span>
          {cameBack.map((o) => {
            const on = chosen.cameback?.includes(o.value)
            return (
              <button key={o.value} type="button" className={`chip ${on ? 'on' : ''}`} aria-pressed={!!on} onClick={() => change((x) => put(x, 'cameback', on ? null : [o.value]))}>
                {o.label} ({num(o.n)}{cameBackTotal ? ` · ${pct(o.n / cameBackTotal, 0)}` : ''})
              </button>
            )
          })}
        </div>
      )}
      {nFilters > 0 && (
        <div className="chip-row" role="status" aria-label="Active filters">
          <span className="muted" style={{ fontSize: 12 }}>Showing people with</span>
          {tags.map((t) => <button key={t.key} type="button" className="chip on" onClick={() => change(t.off)} title="Remove this filter">{t.text} ✕</button>)}
        </div>
      )}
      {chosen.lastseen && <div className="muted" style={{ fontSize: 12 }}>“Last seen” looks across all time, so the dates at the top are not applied to this list.</div>}
      {panel && <UserFilters value={chosen} onChange={change} facets={facets.data} />}
      {facets.error && <div className="banner err">Could not load the filter choices. {facets.error}</div>}
      <Loading state={s}>
        {({ rows, total, untracked }) => {
          const ticked = rows.filter((r) => sel.has(r.person_key))
          return (
            <>
              <UntrackedNote untracked={untracked} />
              <Card title={`${num(total)} people`} sub="a person = a logged-in account, or an anonymous browser · click a row for their full profile · click a column title to sort · a person who later ordered is never a cart or checkout abandoner"
                right={<ExportBtn name="people" rows={rows} fields={[['Name', 'name'], ['Phone', 'phone10'], ['Email', 'email'], ['Segment', 'segment'], ['First channel', 'first_channel'], ['Skin quiz', 'quiz'], ['Interests', 'interests'], ['City', 'city'], ['State', 'state'], ['Sessions', 'sessions'], ['Orders', 'orders'], ['Revenue', 'revenue'], ['Age', 'age_bucket'], ['Skin type', 'skin_type']]} />}>
                <BulkExclude rows={ticked} noun="users" onClear={() => setSel(new Set())} fields={[
                  { label: 'user account', kind: 'user_id', get: (r) => r.user_id }, { label: 'browser', kind: 'visitor_id', get: (r) => (r.user_id ? null : r.person_key) },
                  { label: 'phone number', kind: 'phone', get: (r) => r.phone10 }, { label: 'email', kind: 'email', get: (r) => r.email },
                ]} />
                <Table scroll selectable selected={sel} onToggle={toggle} onToggleAll={toggleAll} rowId={(r) => r.person_key}
                  sort={sort} onSort={(k) => setSort(nextSort(sort, k, TEXT_SORTS))}
                  onRow={(r) => f.go('person', { key: r.person_key })} rowClass={(r) => (r.is_excluded ? 'excluded' : '')} cols={[
                    { label: 'Person', cls: 'nw', sortBy: 'name', render: (r) => r.name || (r.is_registered ? <span className="muted">no name</span> : <span className="muted mono">anon {r.person_key.slice(0, 8)}</span>) },
                    { label: 'Phone', cls: 'mono', render: (r) => r.phone10 || '–' },
                    { label: 'Email', sortBy: 'email', render: (r) => (r.email ? <span className="trunc" style={{ display: 'block', maxWidth: 190 }} title={r.email}>{r.email}</span> : <span className="muted">–</span>) },
                    { label: 'Segment', sortBy: 'segment', render: (r) => labelButton({ segment: [r.segment] }, `Show everyone at “${r.segment}”`, <Badge tone={TONE[r.segment]}>{r.segment}</Badge>) },
                    { label: 'Skin quiz', cls: 'nw', render: (r) => (r.quiz ? labelButton(r.quiz === 'Completed' ? { has: ['quiz_done'] } : { has: ['quiz_start'], lacks: ['quiz_done'] }, 'Filter by this', <Badge tone={r.quiz === 'Completed' ? 'good' : 'warn'}>{r.quiz}</Badge>) : <span className="muted">–</span>) },
                    { label: 'Interests', render: (r) => (r.labels?.length ? (
                      <div className="label-list" title={r.interests}>
                        {r.labels.slice(0, 3).map((l) => <span key={l.key}>{labelButton(labelFilter(l.key), `Show everyone with “${l.title}”`, <Badge>{l.title}</Badge>)}</span>)}
                        {r.labels.length > 3 && <span className="muted" style={{ fontSize: 11.5 }}>+{r.labels.length - 3}</span>}
                      </div>
                    ) : <span className="muted">–</span>) },
                    { label: 'First source', sortBy: 'first_channel', render: (r) => (r.first_channel ? <button type="button" className="label-btn label-text" title={`${r.first_campaign || ''} · click to filter by this source`} onClick={pick({ channel: [r.first_channel] })} onKeyDown={(e) => e.stopPropagation()}>{r.first_channel}</button> : '–') },
                    { label: 'Location', sortBy: 'city', render: (r) => <span title={r.ip_city && r.ip_city !== r.city ? `Visitor IP says ${r.ip_city}` : ''}>{[r.city, r.state].filter(Boolean).join(', ') || '–'}</span> },
                    { label: 'Pincode', cls: 'mono', sortBy: 'delivery_pincode', render: (r) => (r.delivery_pincode ? <>{r.delivery_pincode}{r.has_saved_address ? <span title="Saved an address"> ✓</span> : null}</> : <span className="muted">–</span>) },
                    { label: 'Sessions', num: true, sortBy: 'sessions', render: (r) => r.sessions },
                    { label: 'Carts', num: true, sortBy: 'cart_sessions', render: (r) => r.cart_sessions }, { label: 'Orders', num: true, sortBy: 'orders', render: (r) => r.orders },
                    { label: 'Revenue', num: true, sortBy: 'revenue', render: (r) => (r.revenue ? inr(r.revenue) : '–') },
                    { label: 'Last seen', cls: 'nw', sortBy: 'last_seen', render: (r) => dt(r.last_seen) },
                    { label: 'First seen', hidden: true, cls: 'nw', sortBy: 'first_seen', render: (r) => dt(r.first_seen) },
                    { label: 'First campaign', hidden: true, render: (r) => <span className="trunc" style={{ display: 'block', maxWidth: 190 }} title={r.first_campaign}>{r.first_campaign && r.first_campaign !== '(not set)' ? r.first_campaign : '–'}</span> },
                    { label: 'Checkouts', hidden: true, num: true, sortBy: 'checkout_sessions', render: (r) => r.checkout_sessions },
                    { label: 'Device', hidden: true, cls: 'nw', render: (r) => `${r.device || '–'}${r.uses_app ? ' · app' : ''}` },
                    { label: 'Gender', hidden: true, render: (r) => r.gender || '–' },
                    { label: 'Skin type', hidden: true, render: (r) => r.skin_type || '–' },
                    { label: 'Age', hidden: true, render: (r) => r.age_bucket || '–' },
                    { label: 'User id', hidden: true, cls: 'mono nw', render: (r) => r.user_id || '–' },
                    { label: '', render: (r) => (r.is_excluded ? <Badge tone="bad">excluded</Badge> : null) },
                  ]} rows={rows} empty="Nobody matches these filters." />
                <Pager total={total} limit={limit} offset={offset} setOffset={setOffset} setLimit={setLimit} />
              </Card>
            </>
          )
        }}
      </Loading>
    </>
  )
}
