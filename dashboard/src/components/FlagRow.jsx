/** One behaviour or trait as a three-way switch, used by the Sessions and Users filters. state: 'any' | 'did' | 'not'. */
export default function FlagRow({ label, hint, state, onChange, words = ['Any', 'Did', 'Did not'] }) {
  return (
    <div className="flag-row" title={hint}>
      <span className={`flag-name ${state !== 'any' ? 'on' : ''}`}>{label}</span>
      <span className="seg" role="group" aria-label={label}>
        {['any', 'did', 'not'].map((k, i) => (
          <button key={k} type="button" className={state === k ? `on ${k}` : ''} aria-pressed={state === k} onClick={() => onChange(k)}>{words[i]}</button>
        ))}
      </span>
    </div>
  )
}
