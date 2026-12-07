import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import Icon from './Icon'

const EVERY = 10 * 60 * 1000  // look for a newer version while the page is open

/** Pulls the newest code from GitHub, waits for the server to rebuild and restart, then reloads the page. Backend: mi/updater.py */
export default function UpdateButton() {
  const [info, setInfo] = useState(null)
  const [step, setStep] = useState('')  // set while an update is running
  const [checking, setChecking] = useState(false)
  const timer = useRef(null)

  const check = useCallback(async () => {
    setChecking(true)
    try {
      const d = await api('/update', { params: { check: true } })
      setInfo(d)
      return d
    } catch { return null } finally { setChecking(false) }
  }, [])

  const follow = useCallback((boot) => {
    const until = Date.now() + 10 * 60 * 1000
    const ask = async () => {
      try {
        const d = await api('/update')
        if (d.boot !== boot) { window.location.reload(); return }  // the new server is up
        if (!d.running) {
          setStep('')
          if (d.error || d.message) window.alert(d.error || d.message)
          check()
          return
        }
        setStep(d.step)
      } catch { setStep('Restarting…') }  // the server is away for a moment
      if (Date.now() > until) { setStep(''); window.alert('The update is taking too long. Check the window where the dashboard was started.'); return }
      timer.current = setTimeout(ask, 1500)
    }
    ask()
  }, [check])

  useEffect(() => {
    check().then((d) => { if (d?.running) follow(d.boot) })
    const every = setInterval(check, EVERY)
    return () => { clearInterval(every); clearTimeout(timer.current) }
  }, [check, follow])

  if (!info?.supported) return null
  const behind = info.behind > 0

  const press = async () => {
    const now = await check()
    if (!now) { window.alert('Could not reach the dashboard server.'); return }
    if (!now.behind) { if (now.error) window.alert(now.error); return }
    if (now.blocked) { window.alert(now.blocked); return }
    setStep('Starting…')
    try {
      const res = await fetch('/api/update', { method: 'POST', headers: { 'X-MI-Update': '1' } })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText)
      follow(now.boot)
    } catch (e) { setStep(''); window.alert(e.message) }
  }

  return (
    <button type="button" className={`pill-btn${behind && !step ? ' update-ready' : ''}`} onClick={press} disabled={!!step || checking}
      title={behind ? `${info.behind} newer change${info.behind === 1 ? '' : 's'} on GitHub: update and restart` : `Version ${info.version}. Press to check again.`}>
      <Icon name="refresh" size={18} />{step || (behind ? 'Update available' : checking ? 'Checking…' : 'Up to date')}
    </button>
  )
}
