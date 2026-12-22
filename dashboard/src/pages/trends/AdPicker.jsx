import { useMemo, useState } from 'react'
import { num } from '../../api'
import Icon from '../../components/Icon'
import Popover from '../../components/Popover'
import { money } from '../map/metrics'

const TOP = 5

function Panel({ ads, value, onChange, types }) {
  const [find, setFind] = useState('')
  const [campaign, setCampaign] = useState('')
  const [type, setType] = useState('')
  const [active, setActive] = useState(false)
  const picked = useMemo(() => new Set(value), [value])
  const campaigns = useMemo(() => [...new Map(ads.map((a) => [a.campaign_id, a.campaign])).entries()], [ads])
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = ads.filter((a) => (!campaign || a.campaign_id === campaign) && (!type || a.type === type) && (!active || a.status === 'ACTIVE')
    && words.every((w) => `${a.name} ${a.campaign} ${a.adset} ${a.ad_id}`.toLowerCase().includes(w)))
  const toggle = (id) => onChange(picked.has(id) ? value.filter((x) => x !== id) : [...value, id])
  const ids = shown.map((a) => a.ad_id)
  return (
    <div className="tr-picker">
      <input className="field" type="search" placeholder="Find an ad, campaign or ad set…" aria-label="Find an ad" value={find} onChange={(e) => setFind(e.target.value)} />
      <div className="tr-filters">
        <select className="field" aria-label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
          <option value="">All campaigns</option>
          {campaigns.map(([id, name]) => <option key={id} value={id}>{name || id}</option>)}
        </select>
        <select className="field" aria-label="Ad type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {Object.entries(types).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <label className="chk"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active only</label>
      </div>
      <div className="tr-actions">
        <button type="button" className="btn small" onClick={() => onChange(ids.slice(0, TOP))} title="The ads that spent most, among those listed">Top {TOP} by spend</button>
        <button type="button" className="btn small" onClick={() => onChange([...new Set([...value, ...ids])])}>Add all {num(ids.length)} listed</button>
        <button type="button" className="btn small" disabled={!value.length} onClick={() => onChange([])}>Clear</button>
        <span className="muted" aria-live="polite">{value.length ? `${num(value.length)} chosen` : 'None chosen: all ads together'}</span>
      </div>
      <div className="tr-list" role="listbox" aria-multiselectable="true" aria-label="Ads">
        {shown.map((a) => (
          <label key={a.ad_id} className={`tr-ad${picked.has(a.ad_id) ? ' on' : ''}`}>
            <input type="checkbox" checked={picked.has(a.ad_id)} onChange={() => toggle(a.ad_id)} />
            {a.image ? <img src={a.image} alt="" loading="lazy" /> : <span className="tr-noimg" />}
            <span className="tr-ad-name"><b className="trunc" title={a.name}>{a.name}</b><span className="muted trunc" title={`${a.campaign} · ${a.adset}`}>{a.campaign}</span></span>
            <span className="tr-ad-spend">{money(a.spend)}{a.status && a.status !== 'ACTIVE' && <small className="muted">{a.status.toLowerCase().replace(/_/g, ' ')}</small>}</span>
          </label>
        ))}
        {!shown.length && <div className="muted" style={{ padding: 10 }}>No ad matches.</div>}
      </div>
    </div>
  )
}

/** The button that opens the list of ads to choose from. value = chosen ad ids. */
export default function AdPicker({ ads, value, onChange, types }) {
  return (
    <Popover align="left" width={520} label="Choose ads" trigger={({ open, toggle }) => (
      <button type="button" className={`chip fs-btn${value.length ? ' on' : ''}`} aria-expanded={open} onClick={toggle}>
        Ads{value.length ? <span className="fs-count">{value.length}</span> : <span className="muted" style={{ marginLeft: 6 }}>all {num(ads.length)}</span>}<Icon name="chevron" size={13} />
      </button>
    )}>
      <Panel ads={ads} value={value} onChange={onChange} types={types} />
    </Popover>
  )
}
