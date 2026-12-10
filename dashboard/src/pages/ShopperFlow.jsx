import { useState } from 'react'
import { useFilters, usePersisted } from '../api'
import { Chips, Search } from '../ui'
import { CHANNELS } from './Funnel'
import FunnelFlow from './FunnelFlow'

/** Between the purchase steps: who went on, who dropped and what both did, as bars, as a word cloud or as tables. */
export default function ShopperFlow() {
  const f = useFilters()
  const [channel, setChannel] = usePersisted('flow.channel', f.prefill?.channel || 'All', !!f.prefill?.channel)
  const [view, setView] = usePersisted('flow.look', 'cloud')
  const [mode, setMode] = usePersisted('flow.count', 'did')
  const [find, setFind] = useState('')
  return (
    <>
      <div className="card ff-toolbar">
        <div role="group" aria-label="Traffic channel"><Chips options={CHANNELS} value={channel} onChange={setChannel} /></div>
        <div className="ff-controls">
          <label><span>View</span><Chips value={view} onChange={setView} options={[{ value: 'cloud', label: 'Word cloud' }, { value: 'graph', label: 'Graph' }, { value: 'table', label: 'Table' }]} /></label>
          <label><span>Events</span><Chips value={mode} onChange={setMode} options={[{ value: 'did', label: 'All events' }, { value: 'first', label: 'First thing done' }]} /></label>
          <Search value={find} onChange={setFind} placeholder="Find an event…" />
        </div>
      </div>
      <FunnelFlow channel={channel === 'All' ? undefined : channel} view={view} mode={mode} find={find.trim().toLowerCase()} />
    </>
  )
}
