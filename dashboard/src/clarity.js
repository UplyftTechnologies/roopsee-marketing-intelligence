// Microsoft Clarity recordings of roopsee.com. The site sends our session id to Clarity as its "custom session ID".
const PROJECT = 'x15l4fckbi'
export const CLARITY_KEEP_DAYS = 30 // older recordings are usually gone from Clarity

export function clarityUrl(sessionId) {
  return `https://clarity.microsoft.com/projects/view/${PROJECT}/impressions?date=Last%20${CLARITY_KEEP_DAYS}%20days&CustomSessionId=${encodeURIComponent(`is;${sessionId}`)}`
}

export const clarityExpired = (startedAt) => Date.now() - new Date(startedAt).getTime() > CLARITY_KEEP_DAYS * 86400000
