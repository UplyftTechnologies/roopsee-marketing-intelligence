import { useEffect, useRef, useState } from 'react'
import { api, num, useApi, useFilters } from '../../api'
import { Card, CopyBtn, Loading } from '../../ui'
import { POSITIONS, ProductLink, Thumb } from './model'
import Viewer, { cleanText } from './Viewer'

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
  reader.onerror = () => reject(new Error('Could not read the file'))
  reader.readAsDataURL(file)
})

export function WorkbookUpload({ workbook }) {
  const { bump } = useFilters()
  const input = useRef(null)
  const [message, setMessage] = useState('')
  const upload = async (event) => {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    setMessage('Importing…')
    try {
      const out = await api('/ingredients/workbook', { method: 'POST', body: { name: file.name, data: await readFile(file) } })
      setMessage(`Imported chips for ${out.products} products.`)
      bump()
    } catch (e) { setMessage(e.message) }
  }
  return (
    <p className="muted ing-note">
      {workbook ? `Chips from “${workbook.file}” (${num(workbook.products)} products), imported ${new Date(workbook.imported_at).toLocaleDateString('en-IN')}. ` : 'No chip workbook imported yet. '}
      <button type="button" className="btn small" onClick={() => input.current.click()}>Import PDP workbook</button>
      <input ref={input} type="file" accept=".xlsx" hidden onChange={upload} /> <span role="status">{message}</span>
    </p>
  )
}

function PictureTexts({ pictures, openViewer }) {
  const texts = pictures.map((x) => cleanText(x.text))
  const all = texts.map((t, i) => t && `Picture ${i + 1}\n${t}`).filter(Boolean).join('\n\n')
  const found = texts.filter(Boolean).length
  const waiting = pictures.filter((x) => x.status === 'not read').length
  return (
    <Card title="Text in pictures" sub={`Text found in ${found} of ${pictures.length} pictures${waiting ? ` · ${waiting} not read yet` : ''}. Shown as the software read it, so check it against the picture. Click a picture to enlarge it.`}
      right={all ? <CopyBtn getText={() => all} /> : null}>
      {!pictures.length && <p className="muted">No pictures on the product sheet.</p>}
      <div className="ing-texts">
        {pictures.map((x, i) => (
          <div key={x.url}>
            <button type="button" aria-label={`Enlarge picture ${i + 1}`} onClick={() => openViewer(i)}><img src={x.url} alt="" loading="lazy" referrerPolicy="no-referrer" /></button>
            {texts[i] ? <pre>{texts[i]}</pre> : <p className="muted">{x.status === 'not read' ? 'Not read yet.' : x.status === 'ok' ? 'No text found in this picture.' : 'Could not be read.'}</p>}
          </div>
        ))}
      </div>
    </Card>
  )
}

function Detail({ data, product, openIngredient }) {
  const state = useApi('/ingredients/product', { product_id: product.id }, { scoped: false })
  const [open, setOpen] = useState(null)  // the tapped chip
  const [ingredient, setIngredient] = useState(null)
  const [viewing, setViewing] = useState(null)  // index of the picture in the viewer
  useEffect(() => {
    const close = (e) => e.key === 'Escape' && setOpen(null)
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [])
  const mine = Object.entries(product.ings).sort((a, b) => a[1][0] - b[1][0])
  const info = ingredient && data.ingredients[ingredient]
  return (
    <Loading state={state}>{({ images, pictures, full_list: full, content }) => (
      <>
        <Card title={product.name} sub={[product.brand, product.category, product.type, product.id].filter(Boolean).join(' · ')}>
          <div className="ing-gallery">
            {images.map((url, i) => <button type="button" key={url} aria-label={`Enlarge picture ${i + 1}`} onClick={() => setViewing(i)}><img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" /></button>)}
            {!images.length && <span className="muted">No pictures on the product sheet.</span>}
          </div>
        </Card>

        <Card title="Chips on the product page" sub={content ? 'Click a chip to read what a shopper sees on tapping it.' : 'This product has no guide content, so the page shows only its ingredient chips below.'}>
          {content?.groups.map(({ group, chips }) => (
            <div key={group} className="ing-group">
              <h4>{group}</h4>
              <div className="chip-row">
                {chips.map((chip) => {
                  const key = `${group}:${chip.label}`
                  return <button type="button" key={key} className={`ing-chip ${chip.tone} ${open?.key === key ? 'on' : ''}`} aria-expanded={open?.key === key}
                    onClick={() => setOpen(open?.key === key ? null : { key, ...chip })}>{chip.label}</button>
                })}
              </div>
              {open?.key.startsWith(`${group}:`) && <div className="ing-bubble" role="status"><strong>{open.item}:</strong> {open.why}</div>}
            </div>
          ))}
          {content?.red_flags.length > 0 && <div className="ing-group"><h4>Red flags & honest warnings</h4><ul>{content.red_flags.map((x) => <li key={x}>{x}</li>)}</ul></div>}
          {content && (content.buy_if.length > 0 || content.skip_reasons.length > 0) && (
            <div className="ing-two">
              <div><h4>Buy if</h4><ul>{content.buy_if.map((x) => <li key={x}>{x}</li>)}</ul></div>
              <div><h4>Skip if</h4><ul>{content.skip_reasons.map((x) => <li key={x}>{x}</li>)}</ul></div>
            </div>
          )}
          {content?.decoder.length > 0 && (
            <div className="ing-group">
              <h4>Ingredient decoder</h4>
              {content.decoder.map((d) => <details key={d.name} className="ing-decoder"><summary>{d.name} <span className="muted">{d.group}</span></summary><p>{d.role}</p></details>)}
            </div>
          )}
          {content && (
            <details className="ing-decoder">
              <summary>Also in the workbook, not shown on the page now (routine, pairing, timeline)</summary>
              {content.texture && <p><strong>Texture:</strong> {content.texture}</p>}
              {content.routine.filter(Boolean).map((r, i) => <p key={r}><strong>{i ? 'Experienced' : 'Beginner'}:</strong> {r}</p>)}
              {content.pairs.length > 0 && <p><strong>Pairs well with:</strong> {content.pairs.join(', ')}</p>}
              {content.avoid.length > 0 && <p><strong>Avoid mixing with:</strong> {content.avoid.join(', ')}</p>}
              {content.timeline.length > 0 && <p><strong>Results:</strong> {content.timeline.join(' · ')}</p>}
            </details>
          )}
          <div className="ing-group">
            <h4>Ingredient chips <span className="muted">({mine.length}) — click for details</span></h4>
            <div className="chip-row">
              {mine.map(([key, [pos, percent]]) => (
                <button type="button" key={key} className={`ing-chip ${pos === 0 ? 'primary' : pos === 1 ? 'secondary' : ''} ${ingredient === key ? 'on' : ''}`}
                  aria-expanded={ingredient === key} title={POSITIONS[pos]} onClick={() => setIngredient(ingredient === key ? null : key)}>
                  {data.ingredients[key].name}{percent ? ` ${percent}` : ''}
                </button>
              ))}
              {!mine.length && <span className="muted">No ingredient data for this product.</span>}
            </div>
            {info && (
              <div className="ing-bubble" role="status">
                <strong>{info.name}</strong> · {info.group} · {POSITIONS[product.ings[ingredient]?.[0]]} · in {num(info.products)} products.
                {info.role && <p>{info.role}</p>}
                <button type="button" className="btn small" onClick={() => openIngredient(ingredient)}>See every product with it</button>
              </div>
            )}
            {full.length > 0 && <details className="ing-decoder"><summary>Full list as written ({full.length})</summary><p>{full.join(', ')}</p></details>}
          </div>
        </Card>

        <PictureTexts pictures={pictures} openViewer={setViewing} />
        {viewing !== null && <Viewer title={product.name} pictures={pictures} index={viewing} setIndex={setViewing} onClose={() => setViewing(null)} />}
      </>
    )}</Loading>
  )
}

export default function ProductView({ data, productId, setProduct, openIngredient }) {
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const list = data.products.filter((p) => !needle || `${p.name} ${p.brand} ${p.id}`.toLowerCase().includes(needle))
  const product = data.products.find((p) => p.id === productId) || list[0]
  return (
    <>
      <WorkbookUpload workbook={data.workbook} />
      <div className="ing-master">
        <Card title={`${num(list.length)} products`}>
          <input className="field" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, brand or ID" aria-label="Find a product" />
          <div className="ing-list">
            {list.map((p) => (
              <div key={p.id} className={p.id === product?.id ? 'on' : ''}>
                <ProductLink p={p} openProduct={setProduct} note={p.has_chips ? 'has chips' : ''} />
              </div>
            ))}
          </div>
        </Card>
        <div className="ing-detail">
          {product ? <Detail key={product.id} data={data} product={product} openIngredient={openIngredient} /> : <Card title="No product"><Thumb /><p className="muted">Nothing matches the search.</p></Card>}
        </div>
      </div>
    </>
  )
}
