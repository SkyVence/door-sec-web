import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { LogEvent } from '../api.ts'
import { dateTime } from '../format.ts'

const FILTERS = [
  { value: '', label: 'All events' },
  { value: 'access.', label: 'Door access' },
  { value: 'access.denied', label: 'Denied only' },
  { value: 'enroll.', label: 'Enrollment' },
  { value: 'user.', label: 'User changes' },
  { value: 'credential.', label: 'Credentials' },
  { value: 'device.', label: 'Readers' },
]

export function LogsView({ live, onError }: { live: LogEvent[]; onError: (msg: string) => void }) {
  const [type, setType] = useState('')
  const [loaded, setLoaded] = useState<LogEvent[]>([])
  const [hasMore, setHasMore] = useState(false)

  useEffect(() => {
    api.events({ type })
      .then((evs) => {
        setLoaded(evs)
        setHasMore(evs.length === 100)
      })
      .catch((e: Error) => onError(e.message))
  }, [type, onError])

  const loadMore = () => {
    const last = loaded.at(-1)
    if (!last) return
    api.events({ type, before: last.id })
      .then((evs) => {
        setLoaded((prev) => [...prev, ...evs])
        setHasMore(evs.length === 100)
      })
      .catch((e: Error) => onError(e.message))
  }

  // Live events newer than the loaded page, matching the filter.
  const newestLoaded = loaded[0]?.id ?? 0
  const fresh = live.filter((e) => e.id > newestLoaded && e.type.startsWith(type))
  const rows = [...fresh, ...loaded]

  return (
    <section className="stack">
      <div className="toolbar">
        <h1>Activity log</h1>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter events">
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>
      {rows.length === 0 ? (
        <p className="empty">Nothing logged yet.</p>
      ) : (
        <div className="card table-wrap">
          <table className="log">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Details</th>
                <th>Reader</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className={`lvl-${e.level}`}>
                  <td className="nowrap mono sub">{dateTime(e.ts)}</td>
                  <td className="nowrap"><span className={`tag ${tagClass(e)}`}>{e.type}</span></td>
                  <td>{e.message}</td>
                  <td className="mono sub">{e.deviceId ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasMore && <button className="more" onClick={loadMore}>Load older</button>}
    </section>
  )
}

function tagClass(e: LogEvent): string {
  if (e.type === 'access.granted' || e.type === 'enroll.completed') return 'ok'
  if (e.level === 'error' || e.type === 'access.denied') return 'bad'
  if (e.level === 'warn') return 'warn'
  return ''
}
