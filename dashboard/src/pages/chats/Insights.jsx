import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { day, dt, num, pct } from '../../api'
import { Badge, Card, Kpi, axis, chartTip, delta } from '../../ui'
import RoopUsage from '../../components/RoopUsage'

/** Ranked horizontal bars; with onPick each one opens the conversations behind it. */
function Bars({ items, total, onPick }) {
  const max = Math.max(...items.map((i) => i.count), 1)
  return (
    <div className="mini-list">
      {items.map((i) => {
        const inner = (
          <>
            <span className="name" title={i.label || i.name}>{i.label || i.name}</span>
            <span className="val">{num(i.count)}{total ? ` · ${Math.round((i.count / total) * 100)}%` : ''}</span>
            <span className="mini-bar"><i style={{ width: `${(i.count / max) * 100}%` }} /></span>
          </>
        )
        return onPick ? <button type="button" key={i.name} className="mini-row rc-bar" onClick={() => onPick(i)} title="Show these conversations">{inner}</button> : <div key={i.name} className="mini-row">{inner}</div>
      })}
    </div>
  )
}

/** A question and Roop's reply; opens the chat. */
function AnswerList({ items, onOpen }) {
  return (
    <div className="rc-answers">
      {items.map((i, n) => (
        <button type="button" key={`${i.conversation}-${n}`} onClick={() => onOpen(i.conversation)}>
          <b>{i.question}</b>
          <span>{i.reply.length > 180 ? `${i.reply.slice(0, 180)}…` : i.reply}</span>
          <small>{dt(i.at)}{i.product_name ? ` · ${i.product_name}` : ''}</small>
        </button>
      ))}
    </div>
  )
}

/** The numbers about Roop. Cards with nothing to show are left out. */
export default function Insights({ d, onFilter, onOpen }) {
  const [written, setWritten] = useState(false)
  const t = d.totals
  const pt = d.prev?.totals
  const rated = t.thumbs_up + t.thumbs_down
  const daily = d.daily.map((r) => ({ date: r.day, value: r.messages, failed: r.failed }))
  const cards = [
    ['What they ask about', 'messages by topic · click one to read the chats that have it', d.topics, t.messages, (i) => onFilter({ topics: [i.name] })],
    ['Most asked questions', 'the same words asked more than once', d.top_questions, null, (i) => onFilter({ question: i.name })],
    ['Products they ask about', 'the product pages Roop was opened on', d.products_asked_about, null, (i) => onFilter({ products: [i.name] })],
    ['Products Roop recommended', 'other products shown as cards in its replies', d.products_recommended, null, (i) => onFilter({ recommended: [i.name] })],
    ['Why messages got no answer', 'shoppers saw an error instead of a reply', d.failures, t.failed, (i) => onFilter({ failures: [i.name] })],
    ['Chat outcomes', null, d.outcomes || [], null, null],
    ['Products customers wanted Roopsee to carry', 'verified products outside the catalogue, once per conversation', d.assortment_demand || [], null, null],
    ['AI model used', null, d.models, t.messages, null],
  ].filter(([, , items]) => items.length)
  return (
    <>
      <div className="kpis rc-kpis">
        <Kpi label="Messages" value={num(t.messages)} d={pt ? delta(t.messages, pt.messages) : null} note={`in ${num(t.chats)} chats, ${t.messages_per_chat} per chat`} />
        <Kpi label="Shoppers" value={num(t.shoppers)} d={pt ? delta(t.shoppers, pt.shoppers) : null} note={`${pct(t.shoppers ? t.logged_in_shoppers / t.shoppers : 0, 0)} logged in`} />
        <Kpi label="With a skin quiz" value={pct(t.shoppers ? t.shoppers_with_quiz / t.shoppers : 0, 0)} note={`${num(t.shoppers_with_quiz)} shoppers`} />
        <Kpi label="No answer" value={pct(t.messages ? t.failed / t.messages : 0, 0)} note={`${num(t.failed)} messages`} />
        <Kpi label="Helpful" value={rated ? pct(t.thumbs_up / rated, 0) : '–'} note={`👍 ${num(t.thumbs_up)} · 👎 ${num(t.thumbs_down)}`} />
        <Kpi label="Couldn’t answer" value={pct(t.answered ? t.could_not_answer / t.answered : 0, 0)} note={`${num(t.could_not_answer)} answers`} />
        <Kpi label="Typical reply time" value={`${(t.median_latency_ms / 1000).toFixed(1)} sec`} note="half are quicker" />
        <Kpi label="Estimated AI cost" value={`₹${t.cost_inr.toFixed(2)}`} note={`₹${t.cost_inr_per_message.toFixed(3)} per message · ${num(t.tokens_per_message)} tokens`} />
      </div>
      {d.link.messages > d.link.with_visit && <div className="rc-sub">{num(d.link.with_visit)} of {num(d.link.messages)} messages could be tied to a visit; the rest were sent where the tracker did not record the answer.</div>}

      <Card title="In short" sub={written ? 'Written from the numbers here, for the dates you picked.' : 'A written overview of these numbers, in plain sentences.'}
        right={<button type="button" className="btn" aria-expanded={written} onClick={() => setWritten(!written)}>{written ? 'Hide summary' : `Show written summary (${d.insights.length})`}</button>}>
        {written && <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>{d.insights.map((i, n) => <li key={n}><Badge tone={i.tone === 'good' ? 'good' : i.tone === 'warn' ? 'warn' : ''}>{i.tone}</Badge> {i.text}</li>)}</ul>}
      </Card>

      <Card title="Messages each day" sub="how many questions shoppers asked Roop">
        <div style={{ height: 220 }}>
          <ResponsiveContainer>
            <BarChart data={daily} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={day} {...axis} minTickGap={32} />
              <YAxis {...axis} width={40} allowDecimals={false} />
              <Tooltip {...chartTip} labelFormatter={day} formatter={(v, n, p) => [`${num(v)}${p.payload.failed ? ` (${p.payload.failed} without an answer)` : ''}`, 'messages']} />
              <Bar dataKey="value" fill="var(--series-1)" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>

      {cards.length > 0 && (
        <div className="grid g2">
          {cards.map(([title, sub, items, total, pick]) => <Card key={title} title={title} sub={sub}><Bars items={items} total={total} onPick={pick} /></Card>)}
        </div>
      )}

      <RoopUsage compact title="Roop by campaign" />

      <div className="grid g2">
        {d.disliked.length > 0 && <Card title="Answers rated not helpful" sub="the clearest signal of what to improve · click one to read the whole chat"><AnswerList items={d.disliked} onOpen={onOpen} /></Card>}
        {d.could_not_answer.length > 0 && <Card title="Questions Roop couldn’t answer" sub="the latest 20 · all of them are under “Couldn’t answer” in the inbox"><AnswerList items={d.could_not_answer} onOpen={onOpen} /></Card>}
      </div>
    </>
  )
}
