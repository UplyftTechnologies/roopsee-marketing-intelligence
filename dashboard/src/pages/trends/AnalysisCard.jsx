import { useMemo, useState } from 'react'
import { day, inr, num, pct } from '../../api'
import { Badge, Card, Table } from '../../ui'
import { money } from '../map/metrics'
import { WEEKDAYS, bestFirst, contribution, describeMetric, flagsOf, goodWhen, movers, summaryOf, windowsOf } from './analysis.js'
import { available, explainTrend } from './metrics'
import { rowOver } from './series.js'

const sign = (r) => `${r > 0 ? '+' : '−'}${pct(Math.abs(r), Math.abs(r) < 0.1 ? 1 : 0)}`
const range = (ds) => (ds.length ? `${day(ds[0])} – ${day(ds[ds.length - 1])}` : '')

/** Sentences about one measure over the days shown. */
function About({ metric, rowOf, dates }) {
  const d = useMemo(() => describeMetric(metric, rowOf, dates), [metric, rowOf, dates])
  const f = metric.fmt
  const g = goodWhen(metric)
  const lines = []
  lines.push(<><b>{f(d.overall)}</b> {metric.kind === 'count' ? 'in total' : 'overall'} over {dates.length} days ({range(dates)}).</>)
  if (d.halves == null) lines.push(<>Too little in either half of the period to call a trend.</>)
  else if (Math.abs(d.halves) < 0.1) lines.push(<>Steady: {f(d.first)} in the first half, {f(d.second)} in the second ({sign(d.halves)}).</>)
  else {
    const good = g === 'neutral' ? null : (d.halves > 0) === (g === 'up')
    lines.push(<>{d.halves > 0 ? 'Rising' : 'Falling'}: {f(d.first)} in the first half of the period, {f(d.second)} in the second ({sign(d.halves)}){good == null ? '' : good ? ', which is better.' : ', which is worse.'}</>)
  }
  if (d.best && d.worst && d.best.date !== d.worst.date) lines.push(<>Best day {day(d.best.date)} ({f(d.best.v)}), weakest {day(d.worst.date)} ({f(d.worst.v)}), among days with spend{metric.base ? ' and enough data' : ''}.</>)
  if (d.weekday) lines.push(<>Strongest on {WEEKDAYS[d.weekday.best.w]}s ({f(d.weekday.best.v)}), weakest on {WEEKDAYS[d.weekday.worst.w]}s ({f(d.weekday.worst.v)}): a {d.weekday.ratio.toFixed(1)}× gap.</>)
  else if (dates.length >= 14) lines.push(<>No clear weekday pattern.</>)
  return (
    <div className="tr-about">
      <h4>{metric.label}</h4>
      <p className="muted">{explainTrend(metric)}</p>
      <ul>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  )
}

/** Which of the chosen ads carries the measure: a bar for each ad (its share of the total for a count, its share of spend otherwise),
 *  with a tick at its share of spend, so an ad that pulls more than its weight shows a bar past the tick. */
function Contribution({ metric, items, dates }) {
  const rows = useMemo(() => bestFirst(metric, contribution(metric, items, rowOver, dates)), [metric, items, dates])
  const [all, setAll] = useState(false)
  const count = metric.kind === 'count'
  const shown = all ? rows : rows.slice(0, 6)
  return (
    <div className="tr-contrib">
      <h4>Which ad carries {metric.label.toLowerCase()}</h4>
      <p className="muted tr-sub">{count ? 'The bar is the ad’s share of the total; the tick is its share of spend. A bar past the tick means it pulls more than its weight.' : 'The bar is the ad’s share of spend; the figure on the right is its own result. Best first.'}</p>
      <ul className="tr-ads">
        {shown.map((r) => {
          const fill = count ? r.share : r.spendShare
          const lead = count && r.share != null && r.spendShare != null ? r.share - r.spendShare : 0
          return (
            <li key={r.ad.ad_id}>
              {r.ad.image ? <img src={r.ad.image} alt="" loading="lazy" /> : <span className="tr-noimg" />}
              <div className="tr-ad-main">
                <div className="trunc" title={r.ad.name}>{r.ad.name}</div>
                <div className="tr-track" title={count ? `Share of the total ${r.share == null ? '–' : pct(r.share, 0)}; share of spend ${r.spendShare == null ? '–' : pct(r.spendShare, 0)}` : `Share of spend ${r.spendShare == null ? '–' : pct(r.spendShare, 0)}`}>
                  <i className={lead > 0.1 ? 'up' : lead < -0.1 ? 'down' : ''} style={{ width: `${Math.min(100, Math.max(0, (fill || 0) * 100))}%` }} />
                  {count && r.spendShare != null && <b style={{ left: `${Math.min(100, r.spendShare * 100)}%` }} />}
                </div>
                <div className="muted tr-ad-meta">Spend {money(r.spend)}{r.spendShare != null ? ` (${pct(r.spendShare, 0)})` : ''}{count && r.share != null ? ` · carries ${pct(r.share, 0)}` : ''}</div>
              </div>
              <b className="tr-ad-val" title={r.thin ? 'Small sample: read with care' : undefined}>{metric.fmt(r.v)}{r.thin ? ' *' : ''}</b>
            </li>
          )
        })}
      </ul>
      {rows.length > 6 && <button type="button" className="btn small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length} ads`}</button>}
    </div>
  )
}

/** What changed lately, what looks wrong, how the chosen measure behaved, and which ad carries it. All from the numbers shown above. */
export default function Analysis({ metric, metrics, rowOf, dates, adCount, compare, items, partialDay }) {
  const win = useMemo(() => windowsOf(dates), [dates])
  const single = adCount === 1
  const usable = useMemo(() => metrics.filter((m) => available(m, adCount, false)), [metrics, adCount])
  const flags = useMemo(() => (win ? flagsOf(rowOf, win, { single, money, pct }) : []), [win, rowOf, single])
  const moved = useMemo(() => (win ? movers(usable, rowOf, win, 8) : []), [win, usable, rowOf])
  const [allMoved, setAllMoved] = useState(false)
  if (!dates.length) return null
  const sum = summaryOf(flags, moved)
  const movedShown = allMoved ? moved : moved.slice(0, 5)
  return (
    <Card title="Analysis" sub={`for ${adCount === 1 ? 'the chosen ad' : `the ${num(adCount)} ads together`} · ${range(dates)}${partialDay ? ' · today left out (still counting)' : ''}`}>
      {!win ? <div className="muted">Choose at least six days to compare the latest days with those before them.</div> : (
        <>
          <div className="tr-verdict" role="status">
            <span className={`tr-pill ${sum.look ? 'warn' : 'good'}`}>{sum.look ? `${sum.look} warning${sum.look === 1 ? '' : 's'}` : 'No warnings'}</span>
            {sum.better > 0 && <span className="tr-pill good">▲ {sum.better} better</span>}
            {sum.worse > 0 && <span className="tr-pill bad">▼ {sum.worse} worse</span>}
            <span className="muted tr-verdict-note">last {win.n} days ({range(win.cur)}) against the {win.n} before ({range(win.prev)})</span>
          </div>
          {flags.length ? (
            <ul className="tr-flags">{flags.map((f) => <li key={f.id} className={f.tone}><b>{f.title}</b><span>{f.detail}</span></li>)}</ul>
          ) : <div className="muted tr-nothing">No sign of ad fatigue, rising cost per purchase, or spend without results.</div>}
          {moved.length ? (
            <div className="tr-moved">
              <Table rows={movedShown} id="meta-trend-movers" cols={[
                { label: 'Moved most', render: (c) => c.m.label },
                { label: 'Before', num: true, render: (c) => c.m.fmt(c.prev) },
                { label: 'Now', num: true, render: (c) => <b>{c.m.fmt(c.cur)}</b> },
                { label: 'Change', num: true, sortBy: (c) => c.rel, render: (c) => (
                  <span className="tr-chgcell"><span className="tr-bar" aria-hidden="true"><i className={c.tone} style={{ width: `${Math.min(100, Math.abs(c.rel) * 100)}%` }} /></span><Badge tone={c.tone}>{sign(c.rel)}</Badge></span>
                ) },
              ]} />
              {moved.length > 5 && <button type="button" className="btn small" onClick={() => setAllMoved(!allMoved)}>{allMoved ? 'Show fewer' : `Show all ${moved.length}`}</button>}
            </div>
          ) : <div className="muted">No measure moved by 10% or more with enough behind it.</div>}
        </>
      )}
      <div className="tr-two">
        <About metric={metric} rowOf={rowOf} dates={dates} />
        {items.length > 1 && <Contribution metric={metric} items={items} dates={dates} />}
      </div>
      <details className="tr-notes">
        <summary>How to read these numbers</summary>
        <p>“Meta” measures are Meta’s own counts, credited within its attribution window (7-day click, 1-day view), so they can differ from “Yours”, which counts only visits and orders tied to the ad by the link it was opened from.</p>
        <p>Rates and costs are worked out from totals, not averaged, so a week or several ads together are right. A hollow dot or * marks a small sample.</p>
        <p>Days after a change are not a verdict: judge an ad on a week or more, and on {inr(300)} or more of spend.{compare ? ' Reach and frequency are read per ad: people overlap, so they cannot be added up.' : ''}</p>
      </details>
    </Card>
  )
}
