import { useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../api.ts'
import type { CredentialKind, Device, Enrollment, UserWithCredentials } from '../api.ts'

interface Props {
  users: UserWithCredentials[]
  devices: Device[]
  enrollment: Enrollment | null
  setEnrollment: (e: Enrollment | null) => void
  refresh: () => void
  onError: (msg: string) => void
}

export function UsersView({ users, devices, enrollment, setEnrollment, refresh, onError }: Props) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [enrollFor, setEnrollFor] = useState<{ user: UserWithCredentials; kind: CredentialKind } | null>(null)
  const [filter, setFilter] = useState('')

  const run = (p: Promise<unknown>) => p.then(refresh).catch((e: Error) => onError(e.message))

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    run(api.createUser(name, email).then(() => (setName(''), setEmail(''))))
  }

  const shown = users.filter((u) =>
    `${u.name} ${u.email ?? ''} ${u.credentials.map((c) => c.value).join(' ')}`.toLowerCase().includes(filter.toLowerCase()),
  )

  return (
    <section className="stack">
      <div className="toolbar">
        <h1>Users <span className="count">{users.length}</span></h1>
        <input type="search" placeholder="Search name, email, card…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>

      <form className="card add-user" onSubmit={add}>
        <input placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        <input placeholder="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} />
        <button type="submit" className="primary">Add user</button>
      </form>

      {shown.length === 0 ? (
        <p className="empty">{users.length ? 'No users match.' : 'No users yet. Add one above, then register a card or fingerprint.'}</p>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Credentials</th>
                <th>Status</th>
                <th className="right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id} className={u.active ? '' : 'muted'}>
                  <td>
                    <div className="strong">{u.name}</div>
                    {u.email && <div className="sub">{u.email}</div>}
                  </td>
                  <td>
                    <div className="chips">
                      {u.credentials.length === 0 && <span className="sub">None</span>}
                      {u.credentials.map((c) => (
                        <span key={c.id} className={`chip ${c.kind}`} title={c.label ?? undefined}>
                          {c.kind === 'card' ? '▭ ' : '◉ '}
                          {c.kind === 'card' ? c.value : `slot ${c.value} · ${c.deviceId}`}
                          <button
                            className="x"
                            aria-label={`Revoke ${c.kind} ${c.value}`}
                            onClick={() => confirm(`Revoke this ${c.kind} from ${u.name}?`) && run(api.revokeCredential(c.id))}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${u.active ? 'ok' : 'off'}`}>{u.active ? 'Active' : 'Disabled'}</span>
                  </td>
                  <td className="right nowrap">
                    <button onClick={() => setEnrollFor({ user: u, kind: 'card' })}>+ Card</button>
                    <button onClick={() => setEnrollFor({ user: u, kind: 'fingerprint' })}>+ Finger</button>
                    <button onClick={() => run(api.updateUser(u.id, { active: !u.active }))}>
                      {u.active ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      className="danger"
                      onClick={() => confirm(`Delete ${u.name} and all their credentials?`) && run(api.deleteUser(u.id))}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {enrollFor && (
        <EnrollDialog
          user={enrollFor.user}
          kind={enrollFor.kind}
          devices={devices}
          enrollment={enrollment}
          setEnrollment={setEnrollment}
          onClose={() => {
            setEnrollFor(null)
            setEnrollment(null)
          }}
        />
      )}
    </section>
  )
}

function EnrollDialog({
  user, kind, devices, enrollment, setEnrollment, onClose,
}: {
  user: UserWithCredentials
  kind: CredentialKind
  devices: Device[]
  enrollment: Enrollment | null
  setEnrollment: (e: Enrollment | null) => void
  onClose: () => void
}) {
  const online = devices.filter((d) => d.online)
  const [deviceId, setDeviceId] = useState(online[0]?.id ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const start = () => {
    setBusy(true)
    setError(null)
    api.startEnrollment(user.id, deviceId, kind)
      .then(setEnrollment)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false))
  }

  const pending = enrollment?.status === 'pending'
  const close = () => {
    if (pending) api.cancelEnrollment(enrollment.id).catch(() => {})
    onClose()
  }

  const what = kind === 'card' ? 'NFC card' : 'fingerprint'

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="enroll-title">
        <h2 id="enroll-title">Register {what} for {user.name}</h2>

        {!enrollment && (
          <>
            {online.length === 0 ? (
              <p className="banner warn">No reader is online. Power one on (or run <code>pnpm api:sim</code>) and try again.</p>
            ) : (
              <label className="field">
                Reader
                <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  {online.map((d) => (
                    <option key={d.id} value={d.id}>{d.name ? `${d.name} (${d.id})` : d.id}</option>
                  ))}
                </select>
              </label>
            )}
            {kind === 'fingerprint' && (
              <p className="sub">Fingerprints are stored on the reader's sensor, so they only work on that reader.</p>
            )}
            {error && <p className="banner error">{error}</p>}
            <div className="actions">
              <button onClick={close}>Cancel</button>
              <button className="primary" disabled={!deviceId || busy} onClick={start}>Start</button>
            </div>
          </>
        )}

        {enrollment && (
          <>
            <div className={`enroll-state ${enrollment.status}`}>
              {pending && <span className="spinner" aria-hidden="true" />}
              <div>
                <div className="strong">
                  {pending
                    ? kind === 'card' ? 'Tap the card on the reader' : 'Place the finger on the sensor'
                    : enrollment.status === 'completed' ? 'Registered' : enrollment.status === 'timeout' ? 'Timed out' : 'Not registered'}
                </div>
                <div className="sub" aria-live="polite">{enrollment.message}</div>
              </div>
            </div>
            <div className="actions">
              {pending ? (
                <button onClick={close}>Cancel</button>
              ) : (
                <>
                  {enrollment.status !== 'completed' && <button onClick={() => setEnrollment(null)}>Try again</button>}
                  <button className="primary" onClick={onClose}>Done</button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
