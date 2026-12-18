import { useState } from 'react'
import type { FormEvent } from 'react'
import { api } from './api.ts'
import type { Me } from './api.ts'

const MIN_PASSWORD_LENGTH = 10

export function LoginPage({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    api.login(email, password)
      .then(onLogin)
      .catch((err: Error) => {
        setError(err.message)
        setPassword('')
      })
      .finally(() => setBusy(false))
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <div className="brand">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path fill="currentColor" d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Zm0 9.5a2 2 0 0 1 1 3.73V17h-2v-1.77a2 2 0 0 1 1-3.73Z" />
          </svg>
          Door Security
        </div>
        <h1>Sign in</h1>
        <label className="field">
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="banner error" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  )
}

export function PasswordDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (next.length < MIN_PASSWORD_LENGTH) return setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters`)
    if (next !== confirm) return setError('The new passwords do not match')
    setBusy(true)
    setError(null)
    api.changePassword(current, next)
      .then(() => setDone(true))
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false))
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="pw-title" onSubmit={submit}>
        <h2 id="pw-title">Change password</h2>
        {done ? (
          <>
            <p className="banner ok">Password changed. Your other sessions were signed out.</p>
            <div className="actions">
              <button type="button" className="primary" onClick={onClose}>Done</button>
            </div>
          </>
        ) : (
          <>
            {/* Lets password managers attach the new password to the right account. */}
            <input type="email" autoComplete="username" value={me.email} readOnly hidden />
            <label className="field">
              Current password
              <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoFocus />
            </label>
            <label className="field">
              New password
              <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={MIN_PASSWORD_LENGTH} />
            </label>
            <label className="field">
              Confirm new password
              <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            </label>
            <p className="sub">At least {MIN_PASSWORD_LENGTH} characters.</p>
            {error && <p className="banner error" role="alert">{error}</p>}
            <div className="actions">
              <button type="button" onClick={onClose}>Cancel</button>
              <button type="submit" className="primary" disabled={busy}>Change password</button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
