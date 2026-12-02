export const short = (id) => (id ? `${String(id).slice(0, 8)}…` : '')
export const norm = (text) => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** The quick filters of the inbox: [key, label, test]. */
export const VIEWS = [
  ['all', 'All', null],
  ['unanswered', 'Couldn’t answer', (c) => c.unanswered > 0],
  ['failed', 'No reply', (c) => c.failed > 0],
  ['disliked', 'Not helpful', (c) => c.thumbs_down > 0],
  ['liked', 'Helpful', (c) => c.thumbs_up > 0],
  ['bought', 'Cart or order', (c) => c.carted || c.ordered],
  ['loggedin', 'Logged in', (c) => c.user_id],
  ['returning', 'Returning', (c) => c.returning],
]

export const EMPTY = { view: 'all', text: '', topics: [], products: [], recommended: [], question: '', failures: [] }

const searched = (c, g) => [c.product_name, c.user_id, c.key, c.visitor_id, c.guest_session_id, c.ip, c.city, c.channel, g?.name, g?.phone10, ...(c.sessions || []), ...c.questions]

/** Does a conversation pass the filters? `shopper` is its returning-shopper group, so a name or phone number finds it too. */
export function passes(c, f, shopper) {
  const test = VIEWS.find(([k]) => k === f.view)?.[2]
  const text = norm(f.text)
  return (!test || test(c))
    && (!f.topics.length || f.topics.some((t) => c.topics.includes(t)))
    && (!f.products.length || f.products.includes(c.product_id))
    && (!f.recommended.length || f.recommended.some((p) => c.recommended.includes(p)))
    && (!f.failures.length || f.failures.some((x) => c.failures.includes(x)))
    && (!f.question || c.questions.some((q) => norm(q) === norm(f.question) || (q.length >= 160 && norm(f.question).startsWith(norm(q)))))
    && (!text || searched(c, shopper).some((v) => String(v || '').toLowerCase().includes(text)))
}

export const shopperName = (c, g) => g?.name || g?.phone10 || (c.user_id ? `Shopper ${short(c.user_id)}` : c.visitor_id ? `Browser ${short(c.visitor_id)}` : 'Guest')
