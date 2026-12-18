import { api } from '../api.ts'
import type { Device } from '../api.ts'
import { ago } from '../format.ts'

interface Props {
  devices: Device[]
  refresh: () => void
  onError: (msg: string) => void
}

export function DevicesView({ devices, refresh, onError }: Props) {
  const run = (p: Promise<unknown>) => p.then(refresh).catch((e: Error) => onError(e.message))

  return (
    <section className="stack">
      <div className="toolbar">
        <h1>Readers <span className="count">{devices.length}</span></h1>
      </div>
      {devices.length === 0 ? (
        <p className="empty">
          No readers have connected yet. A reader appears here as soon as it publishes to
          <code> doorsec/devices/&lt;id&gt;/status</code>. Try <code>pnpm api:sim</code>.
        </p>
      ) : (
        <div className="grid">
          {devices.map((d) => (
            <article key={d.id} className="card device">
              <header>
                <span className={`dot ${d.online ? 'ok' : 'bad'}`} />
                <div>
                  <div className="strong">{d.name ?? d.id}</div>
                  <div className="sub mono">{d.id}</div>
                </div>
              </header>
              <dl>
                <dt>Status</dt>
                <dd>{d.online ? 'Online' : 'Offline'}</dd>
                <dt>Last seen</dt>
                <dd title={d.lastSeen ?? ''}>{ago(d.lastSeen)}</dd>
                {d.info &&
                  Object.entries(d.info).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt>{k}</dt>
                      <dd className="mono">{String(v)}</dd>
                    </div>
                  ))}
              </dl>
              <footer>
                <button
                  onClick={() => {
                    const name = prompt('Reader name', d.name ?? '')
                    if (name !== null) run(api.renameDevice(d.id, name))
                  }}
                >
                  Rename
                </button>
                {!d.online && (
                  <button className="danger" onClick={() => confirm(`Remove ${d.id} from the list?`) && run(api.deleteDevice(d.id))}>
                    Remove
                  </button>
                )}
              </footer>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
