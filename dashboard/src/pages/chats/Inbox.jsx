import { useEffect, useMemo, useRef, useState } from 'react'
import { dt, num, usePersisted } from '../../api'
import { ExportBtn, Search } from '../../ui'
import MultiSelect, { FilterTags } from '../../components/MultiSelect'
import Conversation from './Conversation'
import { EMPTY, VIEWS, norm, passes, shopperName } from './common'

const SORTS = [['new', 'Newest first', (a, b) => String(b.updated_at).localeCompare(String(a.updated_at))], ['old', 'Oldest first', (a, b) => String(a.updated_at).localeCompare(String(b.updated_at))],
  ['long', 'Most messages first', (a, b) => b.messages - a.messages || String(b.updated_at).localeCompare(String(a.updated_at))]]
const STEP = 100  // conversations drawn at a time

const count = (list, get) => {
  const c = new Map()
  list.forEach((x) => [get(x)].flat().filter(Boolean).forEach((v) => c.set(v, (c.get(v) || 0) + 1)))
  return c
}
const choices = (counts, label = (v) => v) => [...counts].map(([value, n]) => ({ value, n, label: label(value) })).sort((a, b) => b.n - a.n || String(a.label).localeCompare(String(b.label)))

function Item({ c, shopper, on, onOpen, inGroup }) {
  const ref = useRef(null)
  useEffect(() => { if (on) ref.current?.scrollIntoView({ block: 'nearest' }) }, [on])
  return (
    <button type="button" ref={ref} className={`rc-item${on ? ' on' : ''}${inGroup ? ' in-group' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => onOpen(c.key)}>
      <span className="rc-item-q">{c.questions[0] || '(no text)'}</span>
      <span className="rc-sub">{dt(c.updated_at)} · {c.messages} message{c.messages === 1 ? '' : 's'}{inGroup ? '' : ` · ${shopperName(c, shopper)}`}{c.city ? ` · ${c.city}` : ''}</span>
      <span className="rc-tags">
        {c.unanswered > 0 && <span className="rc-tag warn">Couldn’t answer{c.unanswered > 1 ? ` ×${c.unanswered}` : ''}</span>}
        {c.failed > 0 && <span className="rc-tag bad">No reply{c.failed > 1 ? ` ×${c.failed}` : ''}</span>}
        {c.thumbs_down > 0 && <span className="rc-tag bad">👎</span>}
        {c.thumbs_up > 0 && <span className="rc-tag good">👍</span>}
        {c.ordered ? <span className="rc-tag good">Order in visit</span> : c.carted ? <span className="rc-tag good">Cart in visit</span> : null}
        {c.topics.slice(0, 2).map((t) => <span key={t} className="rc-tag">{t}</span>)}
      </span>
    </button>
  )
}

/** The conversations on the left, the chosen chat in the middle, who it was on the right. */
export default function Inbox({ d, filters, setFilters, open, setOpen }) {
  const [sort, setSort] = usePersisted('chats.sort', 'new')
  const [grouped, setGrouped] = usePersisted('chats.grouped', false)
  const [shut, setShut] = useState(() => new Set())
  const [drawn, setDrawn] = useState(STEP)
  const root = useRef(null)
  const set = (k, v) => setFilters({ ...filters, [k]: v })
  const all = d.conversations
  const shoppers = useMemo(() => {  // conversation key -> its returning-shopper group
    const m = new Map()
    ;(d.returning || []).forEach((g) => g.chats.forEach((c) => m.set(c.key, g)))
    return m
  }, [d.returning])
  const names = useMemo(() => new Map([...d.products_asked_about, ...d.products_recommended].map((p) => [p.name, p.label])), [d])
  const list = useMemo(() => all.filter((c) => passes(c, filters, shoppers.get(c.key))).sort(SORTS.find(([k]) => k === sort)?.[2] || SORTS[0][2]), [all, filters, sort, shoppers])
  // each quick filter's count: what it would list with the other filters as they are
  const viewCounts = useMemo(() => {
    const base = all.filter((c) => passes(c, { ...filters, view: 'all' }, shoppers.get(c.key)))
    return Object.fromEntries(VIEWS.map(([k, , test]) => [k, test ? base.filter(test).length : base.length]))
  }, [all, filters, shoppers])
  const topics = useMemo(() => choices(count(all, (c) => c.topics)), [all])
  const products = useMemo(() => {
    const own = new Map(all.filter((c) => c.product_id).map((c) => [c.product_id, c.product_name]))
    return choices(count(all, (c) => c.product_id), (v) => own.get(v) || v)
  }, [all])
  // rows in list order; grouped: a returning shopper's chats sit together, where their first listed chat is
  const rows = useMemo(() => {
    if (!grouped) return list.map((c) => ({ c }))
    const done = new Set()
    return list.flatMap((c) => {
      const g = shoppers.get(c.key)
      if (!g) return [{ c }]
      if (done.has(g.key)) return []
      done.add(g.key)
      const mine = list.filter((x) => shoppers.get(x.key) === g)
      return [{ g, n: mine.length, first: c }, ...(shut.has(g.key) ? [] : mine.map((x) => ({ c: x, inGroup: true })))]
    })
  }, [list, grouped, shoppers, shut])
  const order = useMemo(() => rows.filter((r) => r.c).map((r) => r.c.key), [rows])
  const position = order.indexOf(open)
  const step = (by) => {
    const next = order[position < 0 ? 0 : position + by]
    if (next) {
      setOpen(next)
      setDrawn((n) => Math.max(n, rows.findIndex((r) => r.c?.key === next) + 10))
    }
  }

  const key = JSON.stringify([filters, sort, grouped])
  const first = useRef(true)
  useEffect(() => { setDrawn(STEP) }, [key])
  useEffect(() => {  // on a wide screen a chat is always showing: the first one, and again when the filters leave the open one out
    const wide = window.matchMedia('(min-width: 761px)').matches
    const changed = !first.current
    first.current = false
    if (wide && order.length && (!open || (changed && !order.includes(open)))) setOpen(order[0])
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, select, textarea, [role="dialog"]')) return
      const inList = e.target.closest?.('.rc-list')
      const by = e.key === 'j' || (e.key === 'ArrowDown' && inList) ? 1 : e.key === 'k' || (e.key === 'ArrowUp' && inList) ? -1 : 0
      if (!by) return
      e.preventDefault()
      step(by)
      if (inList) setTimeout(() => root.current?.querySelector('.rc-item.on')?.focus({ preventScroll: true }), 0)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const tags = [
    ...filters.topics.map((t) => ({ key: `t:${t}`, label: `Topic: ${t}`, remove: () => set('topics', filters.topics.filter((x) => x !== t)) })),
    ...filters.products.map((p) => ({ key: `p:${p}`, label: `Asked from: ${names.get(p) || products.find((o) => o.value === p)?.label || p}`, remove: () => set('products', filters.products.filter((x) => x !== p)) })),
    ...filters.recommended.map((p) => ({ key: `r:${p}`, label: `Roop showed: ${names.get(p) || p}`, remove: () => set('recommended', filters.recommended.filter((x) => x !== p)) })),
    ...filters.failures.map((x) => ({ key: `f:${x}`, label: `No reply: ${x}`, remove: () => set('failures', filters.failures.filter((y) => y !== x)) })),
    ...(filters.question ? [{ key: 'q', label: `Question: “${norm(filters.question)}”`, remove: () => set('question', '') }] : []),
  ]
  return (
    <>
      <div className="rc-filters">
        <div className="chip-row" role="group" aria-label="Quick filters">
          {VIEWS.map(([k, label]) => <button key={k} type="button" className={`chip${filters.view === k ? ' on' : ''}`} aria-pressed={filters.view === k} onClick={() => set('view', k)}>{label} {num(viewCounts[k])}</button>)}
        </div>
        <div className="fs-bar">
          <Search value={filters.text} onChange={(v) => set('text', v)} placeholder="Search questions, shopper, phone, product, city, IP…" />
          <MultiSelect label="Topic" options={topics} value={filters.topics} onChange={(v) => set('topics', v)} />
          <MultiSelect label="Asked from product" options={products} value={filters.products} onChange={(v) => set('products', v)} />
          <select className="field" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort conversations">{SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
          <label className="rc-toggle"><input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> Group returning shoppers</label>
          <ExportBtn name="roop-chats" rows={list} fields={[['Last message', 'updated_at'], ['Shopper', (c) => (c.user_id ? `logged in ${c.user_id}` : 'guest')], ['First question', (c) => c.questions[0]], ['All questions', (c) => c.questions.join(' | ')], ['Messages', 'messages'], ['Topics', (c) => c.topics.join(', ')], ['Product', 'product_name'],
            ['Could not answer', 'unanswered'], ['Helpful', 'thumbs_up'], ['Not helpful', 'thumbs_down'], ['No reply', 'failed'], ['Cart in visit', (c) => (c.carted ? 'yes' : '')], ['Order in visit', (c) => (c.ordered ? 'yes' : '')], ['City', 'city'], ['IP', 'ip'], ['Channel', 'channel'], ['Device', 'device'], ['Session ids', (c) => c.sessions.join(' ')]]} />
        </div>
        <FilterTags items={tags} onClear={() => setFilters({ ...EMPTY, view: filters.view, text: filters.text })} />
      </div>
      <div className={`rc-inbox${open ? ' has-open' : ''}`} ref={root}>
        <div className="rc-list">
          <div className="rc-list-head">{num(list.length)} conversation{list.length === 1 ? '' : 's'}{d.conversations_total > all.length ? ` · latest ${num(all.length)} of ${num(d.conversations_total)}, pick fewer days for the rest` : ''}</div>
          {!list.length && <div className="empty">No conversation matches.<br /><button type="button" className="rc-link" onClick={() => setFilters(EMPTY)}>Clear all filters</button></div>}
          {rows.slice(0, drawn).map((r) => (r.g ? (
            <button type="button" key={`g:${r.g.key}`} className="rc-group" aria-expanded={!shut.has(r.g.key)} onClick={() => setShut((x) => { const n = new Set(x); if (n.has(r.g.key)) n.delete(r.g.key); else n.add(r.g.key); return n })}>
              <span aria-hidden="true">{shut.has(r.g.key) ? '▸' : '▾'}</span><b>{shopperName(r.first, r.g)}</b><span className="rc-sub">{r.n} of {r.g.n_chats} chats · {r.g.kind === 'account' ? 'logged in' : r.g.kind === 'browser' ? 'same browser' : 'guest'}</span>
            </button>
          ) : <Item key={r.c.key} c={r.c} shopper={shoppers.get(r.c.key)} inGroup={r.inGroup} on={open === r.c.key} onOpen={setOpen} />))}
          {rows.length > drawn && <button type="button" className="btn small rc-more" onClick={() => setDrawn(drawn + STEP)}>Show more ({num(rows.length - drawn)} left)</button>}
        </div>
        {open ? <Conversation chatKey={open} position={position} total={order.length} onStep={step} onBack={() => setOpen('')} />
          : <div className="rc-chat rc-none"><div className="empty">Pick a conversation to read it.</div></div>}
      </div>
      <div className="rc-sub rc-keys">Keys: J / K, or ↓ / ↑ inside the list, move between conversations.</div>
    </>
  )
}
