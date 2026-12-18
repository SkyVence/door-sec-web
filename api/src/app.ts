// HTTP API consumed by the web UI. Mounted under /api (nginx proxies it).
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { credentials, devices, enrollments, events, users } from './db.ts'
import { log, subscribe } from './bus.ts'
import {
  EnrollError,
  cancelEnrollment,
  deleteFingerprintOnDevice,
  mqttConnected,
  startEnrollment,
} from './mqtt.ts'
import type { StreamMessage } from './types.ts'
import { authRoutes, requireAdmin } from './auth.ts'
import type { AuthEnv } from './auth.ts'

export const app = new Hono<AuthEnv>().basePath('/api')

// Everything below needs a signed-in admin, except /health and /auth/login.
app.use('*', requireAdmin)
app.route('/auth', authRoutes)

class BadRequest extends Error {}

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json()
    if (typeof b === 'object' && b !== null && !Array.isArray(b)) return b as Record<string, unknown>
  } catch {
    /* fall through */
  }
  throw new BadRequest('Expected a JSON object body')
}

function str(v: unknown, field: string, { max = 120, optional = false } = {}): string | null {
  if (v === undefined || v === null || v === '') {
    if (optional) return null
    throw new BadRequest(`${field} is required`)
  }
  if (typeof v !== 'string') throw new BadRequest(`${field} must be a string`)
  const s = v.trim()
  if (!s && !optional) throw new BadRequest(`${field} is required`)
  if (s.length > max) throw new BadRequest(`${field} must be at most ${max} characters`)
  return s || null
}

const idParam = (raw: string) => {
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new BadRequest('Invalid id')
  return n
}

app.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: err.message }, 400)
  if (err instanceof EnrollError) return c.json({ error: err.message }, err.status)
  console.error(err)
  return c.json({ error: 'Internal server error' }, 500)
})

app.get('/health', (c) => c.json({ ok: true, mqtt: mqttConnected() }))

// ---- users ----------------------------------------------------------------

app.get('/users', (c) => c.json(users.list()))

app.post('/users', async (c) => {
  const b = await body(c)
  const user = users.create(str(b.name, 'name')!, str(b.email, 'email', { optional: true }))
  log('info', 'user.created', `User ${user.name} created`, { userId: user.id })
  return c.json(user, 201)
})

app.patch('/users/:id', async (c) => {
  const id = idParam(c.req.param('id'))
  const b = await body(c)
  const before = users.get(id)
  if (!before) return c.json({ error: 'User not found' }, 404)
  const user = users.update(id, {
    name: b.name === undefined ? undefined : str(b.name, 'name')!,
    email: b.email === undefined ? undefined : str(b.email, 'email', { optional: true }),
    active: typeof b.active === 'boolean' ? b.active : undefined,
  })!
  if (before.active !== user.active) {
    log('warn', user.active ? 'user.activated' : 'user.deactivated',
      `User ${user.name} ${user.active ? 'reactivated' : 'deactivated'}`, { userId: id })
  } else {
    log('info', 'user.updated', `User ${user.name} updated`, { userId: id })
  }
  return c.json(user)
})

app.delete('/users/:id', (c) => {
  const id = idParam(c.req.param('id'))
  const user = users.get(id)
  if (!user) return c.json({ error: 'User not found' }, 404)
  const creds = credentials.forUser(id)
  users.delete(id) // credentials cascade
  for (const cr of creds) if (cr.kind === 'fingerprint' && cr.deviceId) deleteFingerprintOnDevice(cr.deviceId, Number(cr.value))
  log('warn', 'user.deleted', `User ${user.name} deleted with ${creds.length} credential(s)`, { data: { userId: id } })
  return c.body(null, 204)
})

// ---- credentials ----------------------------------------------------------

app.patch('/credentials/:id', async (c) => {
  const id = idParam(c.req.param('id'))
  const b = await body(c)
  const cred = credentials.get(id)
  if (!cred) return c.json({ error: 'Credential not found' }, 404)
  const label = str(b.label, 'label', { max: 60, optional: true })
  return c.json(credentials.setLabel(id, label))
})

app.delete('/credentials/:id', (c) => {
  const id = idParam(c.req.param('id'))
  const cred = credentials.get(id)
  if (!cred) return c.json({ error: 'Credential not found' }, 404)
  credentials.delete(id)
  if (cred.kind === 'fingerprint' && cred.deviceId) deleteFingerprintOnDevice(cred.deviceId, Number(cred.value))
  const user = users.get(cred.userId)
  log('warn', 'credential.revoked',
    `${cred.kind === 'card' ? `Card ${cred.value}` : `Fingerprint slot ${cred.value} on ${cred.deviceId}`} revoked from ${user?.name}`,
    { userId: cred.userId, deviceId: cred.deviceId })
  return c.body(null, 204)
})

// ---- enrollment -----------------------------------------------------------

app.post('/enrollments', async (c) => {
  const b = await body(c)
  const kind = b.kind
  if (kind !== 'card' && kind !== 'fingerprint') throw new BadRequest('kind must be "card" or "fingerprint"')
  const userId = typeof b.userId === 'number' ? b.userId : NaN
  if (!Number.isInteger(userId)) throw new BadRequest('userId is required')
  const deviceId = str(b.deviceId, 'deviceId', { max: 64 })!
  return c.json(startEnrollment(userId, deviceId, kind), 202)
})

app.get('/enrollments', (c) => c.json(enrollments.recent()))

app.get('/enrollments/:id', (c) => {
  const e = enrollments.get(c.req.param('id'))
  return e ? c.json(e) : c.json({ error: 'Enrollment not found' }, 404)
})

app.post('/enrollments/:id/cancel', (c) => {
  const e = cancelEnrollment(c.req.param('id'))
  return e ? c.json(e) : c.json({ error: 'Enrollment not found' }, 404)
})

// ---- devices --------------------------------------------------------------

app.get('/devices', (c) => c.json(devices.list()))

app.patch('/devices/:id', async (c) => {
  const b = await body(c)
  const d = devices.rename(c.req.param('id'), str(b.name, 'name', { max: 60, optional: true }))
  return d ? c.json(d) : c.json({ error: 'Device not found' }, 404)
})

app.delete('/devices/:id', (c) => {
  const id = c.req.param('id')
  if (!devices.delete(id)) return c.json({ error: 'Device not found' }, 404)
  log('warn', 'device.removed', `Device ${id} removed from the list`, { deviceId: id })
  return c.body(null, 204)
})

// ---- logs -----------------------------------------------------------------

app.get('/events', (c) => {
  const q = c.req.query()
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500)
  return c.json(
    events.list({
      limit,
      before: q.before ? Number(q.before) : undefined,
      type: q.type || undefined,
      deviceId: q.deviceId || undefined,
      userId: q.userId ? Number(q.userId) : undefined,
    }),
  )
})

/** Server-sent events: live log entries, device status and enrollment progress. */
app.get('/stream', (c) =>
  streamSSE(c, async (stream) => {
    const queue: StreamMessage[] = []
    let wake: (() => void) | null = null
    const unsubscribe = subscribe((m) => {
      queue.push(m)
      wake?.()
    })
    stream.onAbort(() => {
      unsubscribe()
      wake?.()
    })
    await stream.writeSSE({ event: 'hello', data: JSON.stringify({ mqtt: mqttConnected() }) })
    while (!stream.aborted) {
      while (queue.length) await stream.writeSSE({ data: JSON.stringify(queue.shift()) })
      // Wake on a new message, or every 25s to send a keep-alive through proxies.
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 25_000)
      })
      wake = null
      if (!queue.length && !stream.aborted) await stream.writeSSE({ event: 'ping', data: '' })
    }
    unsubscribe()
  }),
)
