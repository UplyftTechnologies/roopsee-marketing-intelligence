import { num, useApi, useFilters, usePersisted } from '../api'
import { Loading } from '../ui'
import Inbox from './chats/Inbox'
import Insights from './chats/Insights'
import { EMPTY } from './chats/common'
import './Chats.css'

/** Roop chats: an inbox to read and filter the conversations, and the numbers about them. Backend: mi/chats.py; parts in ./chats/ */
export default function Chats() {
  const f = useFilters()
  const asked = f.prefill?.chat || ''  // opened from a session: that chat
  const [tab, setTab] = usePersisted('chats.tab', 'inbox', !!asked)
  const [open, setOpen] = usePersisted('chats.open', asked, !!asked)
  const [saved, setFilters] = usePersisted('chats.filters', EMPTY, !!asked)
  const filters = { ...EMPTY, ...saved }
  const s = useApi('/chats', { compare: f.compare || undefined })
  const show = (patch) => { setFilters({ ...EMPTY, ...patch }); setOpen(''); setTab('inbox') }
  const read = (key) => { setFilters(EMPTY); setOpen(key); setTab('inbox') }
  return (
    <Loading state={s}>
      {(d) => {
        if (!d.ready) return <div className="banner err">The Roop chat table is not built yet. Press <b>Refresh dashboard</b> (top right) to pull and build it.</div>
        const t = d.totals
        return (
          <>
            <div className="rc-top">
              <nav className="rc-tabs" aria-label="Roop chats view">
                {[['inbox', 'Inbox'], ['insights', 'Insights']].map(([k, label]) => <button type="button" key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{label}</button>)}
              </nav>
              <div className="rc-summary">
                <span><b>{num(t.chats)}</b> chats</span>
                <span><b>{num(t.messages)}</b> messages</span>
                <button type="button" className="rc-link" onClick={() => show({ view: 'unanswered' })} title="Show the chats with an answer that fell short"><b>{num(t.could_not_answer)}</b> answers fell short</button>
                <span>👍 <b>{num(t.thumbs_up)}</b> · 👎 <b>{num(t.thumbs_down)}</b></span>
              </div>
            </div>
            {tab === 'insights' ? <Insights d={d} onFilter={show} onOpen={read} /> : <Inbox d={d} filters={filters} setFilters={setFilters} open={open} setOpen={setOpen} />}
          </>
        )
      }}
    </Loading>
  )
}
