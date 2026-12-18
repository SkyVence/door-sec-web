import { useCallback, useEffect, useState } from 'react'
import { api, setUnauthorizedHandler, useStream } from './api.ts'
import type { Device, Enrollment, LogEvent, Me, StreamMessage, UserWithCredentials } from './api.ts'
import { LoginPage, PasswordDialog } from './Auth.tsx'
import { UsersView } from './views/Users.tsx'
import { DevicesView } from './views/Devices.tsx'
import { LogsView } from './views/Logs.tsx'
import './App.css'

type Tab = 'users' | 'devices' | 'logs'
const TABS: { id: Tab; label: string }[] = [
  { id: 'users', label: 'Users' },
  { id: 'devices', label: 'Readers' },
  { id: 'logs', label: 'Activity log' },
]

function initialTab(): Tab {
  const h = location.hash.slice(1)
  return TABS.some((t) => t.id === h) ? (h as Tab) : 'users'
}

export default function App() {
  // undefined = still checking the session, null = signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined)

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null))
    api.me().then(setMe).catch(() => setMe(null))
  }, [])

  if (me === undefined) return null
  if (me === null) return <LoginPage onLogin={setMe} />
  return <Dashboard me={me} onLogout={() => setMe(null)} />
}

function Dashboard({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [showPassword, setShowPassword] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tab, setTab] = useState<Tab>(initialTab)
  const [users, setUsers] = useState<UserWithCredentials[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [liveEvents, setLiveEvents] = useState<LogEvent[]>([])
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null)
  const [streamUp, setStreamUp] = useState(false)
  const [mqttUp, setMqttUp] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refreshUsers = useCallback(() => api.users().then(setUsers).catch((e: Error) => setError(e.message)), [])
  const refreshDevices = useCallback(() => api.devices().then(setDevices).catch((e: Error) => setError(e.message)), [])

  useEffect(() => {
    refreshUsers()
    refreshDevices()
  }, [refreshUsers, refreshDevices])

  useEffect(() => {
    const check = () => api.health().then((h) => setMqttUp(h.mqtt)).catch(() => setMqttUp(null))
    check()
    const t = setInterval(check, 15_000)
    return () => clearInterval(t)
  }, [])

  useStream(
    (m: StreamMessage) => {
      if (m.type === 'event') {
        setLiveEvents((prev) => [m.event, ...prev].slice(0, 200))
        if (m.event.type.startsWith('mqtt.')) setMqttUp(m.event.type === 'mqtt.connected')
        if (m.event.type.startsWith('credential.') || m.event.type.startsWith('user.')) refreshUsers()
      } else if (m.type === 'device') {
        setDevices((prev) => {
          const i = prev.findIndex((d) => d.id === m.device.id)
          return i < 0 ? [...prev, m.device] : prev.map((d) => (d.id === m.device.id ? m.device : d))
        })
      } else if (m.type === 'enrollment') {
        setEnrollment((cur) => (cur?.id === m.enrollment.id ? m.enrollment : cur))
        if (m.enrollment.status === 'completed') refreshUsers()
      }
    },
    (up) => {
      setStreamUp(up)
      if (up) refreshDevices()
    },
  )

  const go = (t: Tab) => {
    setTab(t)
    history.replaceState(null, '', `#${t}`)
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path fill="currentColor" d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Zm0 9.5a2 2 0 0 1 1 3.73V17h-2v-1.77a2 2 0 0 1 1-3.73Z" />
          </svg>
          Door Security
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => go(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="conn">
          <span className={`dot ${streamUp ? 'ok' : 'bad'}`} /> API
          <span className={`dot ${mqttUp ? 'ok' : mqttUp === false ? 'bad' : 'unknown'}`} /> MQTT
        </div>
        <div className="account">
          <button aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
            {me.email} ▾
          </button>
          {menuOpen && (
            <div className="menu" role="menu" onClick={() => setMenuOpen(false)}>
              <button role="menuitem" onClick={() => setShowPassword(true)}>Change password</button>
              <button role="menuitem" onClick={() => api.logout().finally(onLogout)}>Sign out</button>
            </div>
          )}
        </div>
      </header>
      {showPassword && <PasswordDialog me={me} onClose={() => setShowPassword(false)} />}

      {error && (
        <div className="banner error" role="alert">
          {error}
          <button className="link" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      <main>
        {tab === 'users' && (
          <UsersView
            users={users}
            devices={devices}
            enrollment={enrollment}
            setEnrollment={setEnrollment}
            refresh={refreshUsers}
            onError={setError}
          />
        )}
        {tab === 'devices' && <DevicesView devices={devices} refresh={refreshDevices} onError={setError} />}
        {tab === 'logs' && <LogsView live={liveEvents} onError={setError} />}
      </main>
    </div>
  )
}
