// Microsoft Clarity recordings of roopsee.com. The site sends our session id to Clarity as its "custom session ID".
const PROJECT = 'x15l4fckbi'
export const CLARITY_KEEP_DAYS = 30 // older recordings are usually gone from Clarity

// from / to: the dashboard's dates (YYYY-MM-DD, days in IST), both included in full. "All time" has none.
export function clarityUrl(sessionId, from, to) {
  const date = from && to
    ? `Custom&start=${Date.parse(`${from}T00:00:00.000+05:30`)}&end=${Date.parse(`${to}T23:59:59.999+05:30`)}`
    : `Last%20${CLARITY_KEEP_DAYS}%20days`
  return `https://clarity.microsoft.com/projects/view/${PROJECT}/impressions?date=${date}&CustomSessionId=${encodeURIComponent(`is;${sessionId}`)}`
}

export const clarityExpired = (startedAt) => Date.now() - new Date(startedAt).getTime() > CLARITY_KEEP_DAYS * 86400000
