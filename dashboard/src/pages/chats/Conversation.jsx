import { useEffect, useRef, useState } from 'react'
import { dt, dur, num, useApi, useFilters } from '../../api'
import { Badge } from '../../ui'
import Icon from '../../components/Icon'
import { STAGE } from '../../shared'
import { short } from './common'

/** The visit a chat happened in, with a way to open the whole session. */
function Visit({ s }) {
  const f = useFilters()
  return (
    <div className="rc-visit">
      <b>{dt(s.started_at)}</b>
      <div className="rc-sub">{dur(s.duration_s)} · {num(s.events)} events · reached: {STAGE[s.f_order ? 5 : s.stage]}</div>
      <div className="rc-sub">{[s.channel, s.campaign && s.campaign !== '(not set)' ? s.campaign : null].filter(Boolean).join(' · ')}</div>
      <div className="rc-sub">{[s.city, s.region].filter(Boolean).join(', ') || 'place unknown'} · {s.is_app ? 'Android app' : s.device || 'device unknown'}{s.ip ? ` · IP ${s.ip}` : ''}</div>
      {s.is_excluded && <Badge tone="bad">hidden internal traffic</Badge>}
      <button type="button" className="rc-link" onClick={() => f.go('session', { key: s.session_id })}>Open the session →</button>
    </div>
  )
}

/** Who was chatting: the person, the page, the products Roop showed, and the visit(s). */
function Context({ c }) {
  const f = useFilters()
  const shown = [...new Set(c.turns.flatMap((t) => t.products))]
  return (
    <>
      <section>
        <h4>Shopper</h4>
        <b>{c.person?.name || (c.user_id ? `Shopper ${short(c.user_id)}` : 'Guest')}</b>
        {c.person && <div className="rc-sub">{[c.person.phone10, c.person.segment, c.person.orders ? `${c.person.orders} order${c.person.orders === 1 ? '' : 's'}` : 'no orders', `${num(c.person.sessions)} visits`].filter(Boolean).join(' · ')}</div>}
        <div className="rc-sub">{c.user_id ? 'Logged in' : 'Not logged in'} · {c.has_quiz ? 'has a skin quiz' : 'no skin quiz'}</div>
        {c.person && <button type="button" className="rc-link" onClick={() => f.go('person', { key: c.person.person_key })}>Open person →</button>}
      </section>
      {c.product_name && <section><h4>Asked from the page of</h4><div>{c.product_name}</div></section>}
      {shown.length > 0 && <section><h4>Products Roop showed ({shown.length})</h4><ul>{shown.map((p) => <li key={p}>{p}</li>)}</ul></section>}
      <section>
        <h4>{c.sessions.length === 1 ? 'Visit' : `Visits (${c.sessions.length})`}</h4>
        {c.sessions.length ? c.sessions.map((s) => <Visit key={s.session_id} s={s} />) : <div className="rc-sub">The visit for this chat wasn’t found in the event log.</div>}
      </section>
    </>
  )
}

const asText = (c) => c.turns.map((t) => `[${dt(t.at)}]\nShopper: ${t.question}\n${t.error ? `No answer: ${t.error}` : `Roop: ${t.reply}`}`).join('\n\n')

/** One Roop conversation, turn by turn, with previous / next through the filtered list. */
export default function Conversation({ chatKey, position, total, onStep, onBack }) {
  const s = useApi(`/chats/${encodeURIComponent(chatKey)}`, {}, { scoped: false })
  const body = useRef(null)
  const [copied, setCopied] = useState('')
  const c = s.data?.key === chatKey ? s.data : null  // while the next one loads, never show the last one under its name
  useEffect(() => { setCopied('') }, [chatKey])
  useEffect(() => { if (c && body.current) body.current.scrollTop = 0 }, [c])
  const copy = async () => {
    try { await navigator.clipboard.writeText(asText(c)); setCopied('Copied ✓') } catch { setCopied('Copy failed') }
  }
  return (
    <>
      <div className="rc-chat">
        <div className="rc-chat-head">
          <button type="button" className="btn small rc-back" onClick={onBack}>← List</button>
          <div className="rc-chat-title">
            <b>{c ? c.product_name || c.person?.name || (c.user_id ? `Shopper ${short(c.user_id)}` : 'Guest chat') : 'Conversation'}</b>
            <span className="rc-sub">{c ? `${c.turns.length} message${c.turns.length === 1 ? '' : 's'} · ${dt(c.turns[0].at)}` : s.error ? '' : 'loading…'}</span>
          </div>
          {c && <button type="button" className="btn small" onClick={copy}>{copied || 'Copy chat'}</button>}
          <span className="rc-step">
            <button type="button" className="rc-iconbtn" disabled={position <= 0} onClick={() => onStep(-1)} aria-label="Previous conversation" title="Previous (↑ or K)"><Icon name="chevron" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
            <span className="rc-sub">{position >= 0 ? `${num(position + 1)} of ${num(total)}` : 'not in this list'}</span>
            <button type="button" className="rc-iconbtn" disabled={position >= total - 1} onClick={() => onStep(1)} aria-label="Next conversation" title="Next (↓ or J)"><Icon name="chevron" size={16} /></button>
          </span>
        </div>
        <div className="rc-turns" ref={body}>
          {s.error && <div className="banner err">Couldn’t load this chat: {s.error} <button type="button" className="btn small" onClick={s.retry}>Try again</button></div>}
          {!c && !s.error && <div className="skeleton" style={{ height: 160 }} />}
          {c?.turns.map((t) => (
            <div key={t.id} className="rc-turn">
              <div className="rc-q">{t.question}</div>
              {t.error ? <div className="rc-a failed">No answer: {t.error}</div> : <div className={`rc-a${t.could_not_answer ? ' weak' : ''}`}>{t.reply}</div>}
              <div className="rc-turn-meta">
                {t.could_not_answer && <span className="rc-tag warn">Couldn’t answer</span>}
                {t.rating === 1 && <span className="rc-tag good">👍 helpful</span>}
                {t.rating === -1 && <span className="rc-tag bad">👎 not helpful</span>}
                {t.outcome && <span className="rc-tag">{t.outcome}</span>}
                <span className="rc-tag">{t.topic}</span>
                <span className="rc-sub">{dt(t.at)}{t.latency_ms ? ` · ${(t.latency_ms / 1000).toFixed(1)} sec` : ''}{t.tokens ? ` · ${num(t.tokens)} tokens` : ''}</span>
              </div>
            </div>
          ))}
          {c && <details className="rc-inline-context"><summary>Shopper and visit</summary><div className="rc-context"><Context c={c} /></div></details>}
        </div>
      </div>
      <aside className="rc-side rc-context" aria-label="Shopper and visit">{c ? <Context c={c} /> : null}</aside>
    </>
  )
}
