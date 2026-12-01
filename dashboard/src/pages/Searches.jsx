import { useMemo, useState } from 'react'
import { dt, num, useApi } from '../api'
import { Card, Chips, Loading, Table } from '../ui'
import Icon from '../components/Icon'
import { CopyBtn } from '../components/profile'
import './Searches.css'

const NO_TERM = '(no term recorded)'
const MATCH_FIELDS = ['term', 'city', 'region', 'ip', 'user_name', 'phone', 'email']
const PREVIEW_TERMS = 5
const share = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 })
const outcomes = [
  { value: 'With results', label: 'With results', tone: 'found', icon: 'check' },
  { value: 'No results', label: 'No results', tone: 'empty', icon: 'alert' },
  { value: 'Unknown', label: 'Count unknown', tone: 'unknown', icon: 'info' },
]
const outcomeTones = Object.fromEntries(outcomes.map(({ value, tone }) => [value, tone]))
const sourceLabels = new Map([['home_searchbar', 'Home search'], ['shop_products_page', 'Shop search']])

const columns = [
  { label: 'Term', cls: 'searches-event-term', render: (r) => r.term || <span className="muted">No term recorded</span> },
  { label: 'Status', cls: 'nw', render: (r) => <span className="searches-status" data-tone={outcomeTones[r.status]}>{r.status}</span> },
  { label: 'Results', num: true, render: (r) => num(r.results_count) },
  { label: 'When (India time)', cls: 'nw', render: (r) => <time dateTime={r.created_at}>{dt(r.created_at)}</time> },
  { label: 'Visit', cls: 'nw', render: (r) => r.session_id ? (
    <div className="searches-visit">
      <a href={`#session/${encodeURIComponent(r.session_id)}`} target="_blank" rel="noopener noreferrer" title={r.session_id} aria-label={`Open visit ${r.session_id} in a new tab`}>
        <span className="mono">{r.session_id.length > 11 ? `${r.session_id.slice(0, 5)}…${r.session_id.slice(-4)}` : r.session_id}</span>
        <span aria-hidden="true">↗</span>
      </a>
      <CopyBtn text={r.session_id} title="Copy session ID" />
    </div>
  ) : '–' },
  { label: 'Type', cls: 'nw', render: (r) => r.kind },
  { label: 'Source', cls: 'searches-event-detail', render: (r) => <span title={r.source || undefined}>{sourceLabels.get(r.source) ?? (r.source || r.page || '–')}</span> },
  { label: 'Person', cls: 'searches-event-detail', render: (r) => r.user_id ? (
    <div className="searches-person">
      <b>{r.user_name || 'Customer'}</b>
      {r.phone && <div>{r.phone}</div>}
      {r.email && <div>{r.email}</div>}
    </div>
  ) : <span className="muted">Guest</span> },
  { label: 'Location', cls: 'searches-event-detail searches-location', render: (r) => [...new Set([r.city, r.region].filter(Boolean))].join(', ') || '–' },
  { label: 'IP', cls: 'mono nw', render: (r) => r.ip?.split(',')[0].trim() || '–' },
]

function SearchMetrics({ totals, totalSearches }) {
  const metrics = [{ label: 'Searches', count: totalSearches, tone: 'total', icon: 'search' },
    ...outcomes.map((outcome) => ({ ...outcome, count: totals[outcome.value] }))]
  return (
    <dl className="searches-metrics" aria-label="Search activity">
      {metrics.map(({ label, count, tone, icon, value }) => (
        <div className="kpi searches-metric" data-tone={tone} key={label}>
          <dt>{label}<span className="searches-metric-icon"><Icon name={icon} size={17} /></span></dt>
          <dd className="searches-metric-count">{num(count)}</dd>
          {value && totalSearches > 0 && <dd className="searches-metric-share">{share.format(count / totalSearches)} of searches</dd>}
        </div>
      ))}
    </dl>
  )
}

function PopularTerms({ topTerms, term, setTerm }) {
  const [expanded, setExpanded] = useState(false)
  const canExpand = topTerms.length > PREVIEW_TERMS
  return (
    <Card title="Most searched terms" right={canExpand && (
      <button type="button" className="btn small searches-term-toggle" aria-expanded={expanded} aria-controls="searches-top-terms" onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : `Show all ${topTerms.length}`}<Icon name="chevron" size={14} />
      </button>
    )}>
      {topTerms.length ? (
        <div className="searches-terms" id="searches-top-terms">
          {topTerms.slice(0, expanded ? topTerms.length : PREVIEW_TERMS).map(([name, count]) => (
            <button type="button" className="searches-term" key={name} aria-pressed={term === name} onClick={() => setTerm(term === name ? '' : name)} title={`Filter events by ${name}`}>
              <span className="searches-term-name">{name}</span>
              <span className="searches-term-count">{num(count)}</span>
              <span className="searches-term-meter" aria-hidden="true"><i style={{ width: `${100 * count / topTerms[0][1]}%` }} /></span>
            </button>
          ))}
        </div>
      ) : <div className="empty">No recorded searches in this period.</div>}
    </Card>
  )
}

function SearchActivity({ rows }) {
  const [view, setView] = useState('all')
  const [term, setTerm] = useState('')
  const { counts, topTerms, totalSearches } = useMemo(() => {
    const counts = { 'With results': 0, 'No results': 0, Unknown: 0, filters: 0 }
    const terms = new Map()
    for (const row of rows) {
      if (row.kind === 'Shop filters') {
        counts.filters += 1
        continue
      }
      counts[row.status] += 1
      const name = row.term || NO_TERM
      terms.set(name, (terms.get(name) || 0) + 1)
    }
    const topTerms = [...terms].sort((a, b) => b[1] - a[1]).slice(0, 15)
    return { counts, topTerms, totalSearches: rows.length - counts.filters }
  }, [rows])

  const shown = useMemo(() => {
    const needle = term.trim().toLowerCase()
    return rows.filter((row) => {
      const category = row.kind === 'Shop filters' ? 'filters' : row.status
      return (view === 'all' || view === category) && (!needle || MATCH_FIELDS.some((field) =>
        String((field === 'term' ? row.term || NO_TERM : row[field]) || '').toLowerCase().includes(needle)))
    })
  }, [rows, term, view])

  const filtered = view !== 'all' || term.trim() !== ''
  const clearFilters = () => { setView('all'); setTerm('') }
  return (
    <div className="stack searches-page">
      <SearchMetrics totals={counts} totalSearches={totalSearches} />
      <PopularTerms topTerms={topTerms} term={term} setTerm={setTerm} />
      <Card title="Search events" sub="Newest first · India time">
        <div className="searches-toolbar">
          <label className="searches-find">
            <Icon name="search" size={16} />
            <input type="search" className="field" value={term} onChange={(e) => setTerm(e.target.value)}
              placeholder="Find a term, place, IP or person" aria-label="Find a search term, place, IP or person" />
          </label>
          <span className="searches-event-count" role="status">
            {filtered ? `${num(shown.length)} of ${num(rows.length)} events` : `${num(rows.length)} ${rows.length === 1 ? 'event' : 'events'}`}
          </span>
          {filtered && <button type="button" className="btn small" onClick={clearFilters}>Clear filters</button>}
        </div>
        <div className="searches-filters" role="group" aria-label="Filter by search outcome">
          <Chips value={view} onChange={setView} options={[
            { value: 'all', label: 'All events' },
            ...outcomes.map(({ value }) => ({ value, label: value })),
            { value: 'filters', label: `Empty shop filters (${num(counts.filters)})` },
          ]} />
        </div>
        <Table id="search-events" scroll pinFirst rows={shown} cols={columns}
          empty={rows.length ? 'No events match these filters.' : 'No search events for this date range.'} />
      </Card>
    </div>
  )
}

export default function Searches() {
  const state = useApi('/searches')
  return <Loading state={state}>{(data) => data.ready
    ? <SearchActivity rows={data.rows} />
    : <div className="banner err">Search events are not ready yet. Use <b>Refresh dashboard</b> to build the reports.</div>}
  </Loading>
}
