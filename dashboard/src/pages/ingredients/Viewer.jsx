import { useEffect, useRef } from 'react'
import { CopyBtn } from '../../ui'

const NO_TEXT = { 'not read': 'Not read yet.', refused: 'Could not download: the server refused.', broken: 'Could not be read: the link is broken or is not a picture.' }

/** The text for the screen: a line that is one stray symbol (a misread mark) is left out. The saved text is not changed. */
export const cleanText = (text) => (text || '').split('\n').filter((line) => {
  const chars = [...line.trim()]
  return chars.length > 1 || /[a-z0-9%&+]/i.test(chars[0] || '')
}).join('\n')

export function Highlight({ text, query }) {
  const needle = query?.trim()
  if (!needle) return text
  const parts = text.split(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'))
  return parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))  // eslint-disable-line react/no-array-index-key
}

/** One picture large, with the text read from it beside it. Arrow keys move between the product's pictures, Esc closes. */
export default function Viewer({ title, pictures, index, setIndex, onClose, query, onProduct }) {
  const dialog = useRef(null)
  const picture = pictures[index]
  useEffect(() => {
    const el = dialog.current
    if (!el.open) el.showModal()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'  // the page behind stays where it is
    return () => { document.body.style.overflow = overflow }
  }, [])
  const step = (by) => setIndex((index + by + pictures.length) % pictures.length)
  if (!picture) return null
  const text = cleanText(picture.text)
  return (
    <dialog ref={dialog} className="ing-viewer" aria-label={`${title}, picture ${index + 1} of ${pictures.length}`} onClose={onClose}
      onClick={(e) => { if (e.target === dialog.current) onClose() }}
      onKeyDown={(e) => { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1) }}>
      <div className="ing-viewer-body">
        <header>
          <strong>{title}</strong>
          <button type="button" className="btn small" onClick={onClose} autoFocus>Close</button>
        </header>
        <div className="ing-viewer-picture">
          <img key={picture.url} src={picture.url} alt={`${title}, picture ${index + 1}`} referrerPolicy="no-referrer" />
          {pictures.length > 1 && (
            <>
              <button type="button" className="prev" aria-label="Previous picture" onClick={() => step(-1)}>‹</button>
              <button type="button" className="next" aria-label="Next picture" onClick={() => step(1)}>›</button>
            </>
          )}
        </div>
        <aside>
          <p className="muted">Picture {index + 1} of {pictures.length}{picture.width ? ` · ${picture.width}×${picture.height}` : ''}</p>
          {picture.flags && <p>{picture.flags.length ? picture.flags.map((f) => <span key={f} className="ing-flag">{f}</span>) : <span className="muted">No problems flagged</span>}</p>}
          <div className="ing-viewer-head">
            <h4>Text in picture</h4>
            {text && <CopyBtn key={picture.url} getText={() => text} />}
          </div>
          {text ? <pre><Highlight text={text} query={query} /></pre> : <p className="muted">{NO_TEXT[picture.status] || 'No text found in this picture.'}</p>}
          <p className="ing-viewer-links">
            <a href={picture.url} target="_blank" rel="noreferrer">Open original</a>
            {onProduct && <button type="button" className="btn small" onClick={onProduct}>Open product</button>}
          </p>
        </aside>
      </div>
    </dialog>
  )
}
