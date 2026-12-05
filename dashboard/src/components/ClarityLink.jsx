import { CLARITY_KEEP_DAYS, clarityExpired, clarityUrl } from '../clarity'

// The icon that opens a session's recording in Microsoft Clarity. `from` / `to` are the dashboard's dates;
// a session outside them (reached with Earlier / Later or a shared link) gets the default Clarity range instead.
export default function ClarityLink({ r, from, to }) {
  const icon = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true" style={{ display: 'block' }}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M10 9l5 3-5 3z" /></svg>
  if (clarityExpired(r.started_at)) return <span className="muted" style={{ display: 'inline-block', opacity: 0.4 }} title={`Older than ${CLARITY_KEEP_DAYS} days: Clarity has usually deleted the recording`} aria-label="No Clarity recording: session too old">{icon}</span>
  const date = String(r.started_at).slice(0, 10)
  const inRange = date >= from && date <= to
  return <a className="btn small" style={{ display: 'inline-block', verticalAlign: 'middle' }} href={clarityUrl(r.session_id, inRange ? from : '', inRange ? to : '')} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
    title="Open this session's recording in Microsoft Clarity (new tab)" aria-label="Open Clarity recording">{icon}</a>
}
