// MQTT bridge to the door readers (ESP32 + NFC + fingerprint sensor).
//
// Topic layout, with <p> = MQTT_PREFIX (default "doorsec") — see api/README.md:
//   device → server  <p>/devices/<id>/status            retained {online, ...info}; LWT {online:false}
//   server → device  <p>/devices/<id>/enroll/start       {enrollmentId, kind, slot?, timeoutMs}
//   server → device  <p>/devices/<id>/enroll/cancel      {enrollmentId}
//   device → server  <p>/devices/<id>/enroll/progress    {enrollmentId, message}
//   device → server  <p>/devices/<id>/enroll/result      {enrollmentId, ok, cardUid? | slot?, error?}
//   device → server  <p>/devices/<id>/access/request     {requestId, method, cardUid? | slot?}
//   server → device  <p>/devices/<id>/access/response    {requestId, granted, user?, reason?}
//   server → device  <p>/devices/<id>/fingerprint/delete {slot}
//   device → server  <p>/devices/<id>/log                {level?, message, ...}
import { randomUUID } from 'node:crypto'
import mqtt from 'mqtt'
import { config } from './config.ts'
import { credentials, devices, enrollments, users } from './db.ts'
import { log, publish } from './bus.ts'
import type { CredentialKind, Enrollment, EventLevel } from './types.ts'

const P = config.mqtt.prefix
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/

const client = mqtt.connect(config.mqtt.url, {
  username: config.mqtt.username,
  password: config.mqtt.password,
  clientId: `door-sec-api-${randomUUID().slice(0, 8)}`,
  reconnectPeriod: 2000,
})

let connected = false
export const mqttConnected = () => connected

client.on('connect', () => {
  connected = true
  log('info', 'mqtt.connected', `Connected to broker ${config.mqtt.url}`)
  client.subscribe(
    [
      `${P}/devices/+/status`,
      `${P}/devices/+/enroll/progress`,
      `${P}/devices/+/enroll/result`,
      `${P}/devices/+/access/request`,
      `${P}/devices/+/log`,
    ],
    { qos: 1 },
  )
})
client.on('close', () => {
  if (connected) log('warn', 'mqtt.disconnected', 'Lost connection to broker, retrying')
  connected = false
})
client.on('error', (err) => console.error('mqtt error:', err.message))

client.on('message', (topic, payload) => {
  const parts = topic.split('/')
  // <prefix>/devices/<id>/<rest...>; the prefix itself may contain slashes.
  const base = P.split('/').length
  if (parts[base] !== 'devices') return
  const deviceId = parts[base + 1]
  const rest = parts.slice(base + 2).join('/')
  if (!deviceId || !DEVICE_ID.test(deviceId)) return

  let body: Record<string, unknown>
  try {
    const parsed: unknown = payload.length ? JSON.parse(payload.toString('utf8')) : {}
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
    body = parsed as Record<string, unknown>
  } catch {
    log('warn', 'mqtt.bad_payload', `Ignored malformed JSON on ${topic}`, { deviceId })
    return
  }

  try {
    switch (rest) {
      case 'status':
        return onStatus(deviceId, body)
      case 'enroll/progress':
        return onEnrollProgress(deviceId, body)
      case 'enroll/result':
        return onEnrollResult(deviceId, body)
      case 'access/request':
        return onAccessRequest(deviceId, body)
      case 'log':
        return onDeviceLog(deviceId, body)
    }
  } catch (err) {
    log('error', 'mqtt.handler_error', `Failed handling ${topic}: ${(err as Error).message}`, { deviceId })
  }
})

function send(deviceId: string, sub: string, body: Record<string, unknown>): void {
  client.publish(`${P}/devices/${deviceId}/${sub}`, JSON.stringify(body), { qos: 1 })
}

/** Card UIDs arrive as "04:a2:1b:..." or "04A21B..."; store as upper-case hex. */
export function normalizeCardUid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const hex = raw.replace(/[\s:-]/g, '').toUpperCase()
  return /^[0-9A-F]{8,20}$/.test(hex) ? hex : null
}

// ---- device → server ------------------------------------------------------

function onStatus(deviceId: string, body: Record<string, unknown>): void {
  const online = body.online !== false
  const { online: _ignored, ...info } = body
  const wasOnline = devices.upsertStatus(deviceId, online, Object.keys(info).length ? info : null)
  if (wasOnline !== online) {
    log(online ? 'info' : 'warn', online ? 'device.online' : 'device.offline',
      `Device ${deviceId} is ${online ? 'online' : 'offline'}`, { deviceId, data: info })
  }
  publish({ type: 'device', device: devices.get(deviceId)! })
  if (!online) {
    const pending = enrollments.pendingForDevice(deviceId)
    if (pending) finishEnrollment(pending, 'failed', 'Device went offline')
  }
}

function onEnrollProgress(deviceId: string, body: Record<string, unknown>): void {
  const e = typeof body.enrollmentId === 'string' ? enrollments.get(body.enrollmentId) : undefined
  if (!e || e.deviceId !== deviceId || e.status !== 'pending') return
  const message = typeof body.message === 'string' ? body.message.slice(0, 200) : 'Working…'
  const updated = enrollments.update(e.id, { message })!
  publish({ type: 'enrollment', enrollment: updated })
}

function onEnrollResult(deviceId: string, body: Record<string, unknown>): void {
  const e = typeof body.enrollmentId === 'string' ? enrollments.get(body.enrollmentId) : undefined
  if (!e || e.deviceId !== deviceId) {
    log('warn', 'enroll.unknown', `Device ${deviceId} reported a result for an unknown enrollment`, { deviceId, data: body })
    return
  }
  if (e.status !== 'pending') return // already timed out or cancelled

  if (body.ok !== true) {
    const reason = typeof body.error === 'string' ? body.error.slice(0, 200) : 'Device reported a failure'
    return finishEnrollment(e, 'failed', reason)
  }

  const user = users.get(e.userId)
  if (!user) return finishEnrollment(e, 'failed', 'User was deleted during enrollment')

  let value: string
  if (e.kind === 'card') {
    const uid = normalizeCardUid(body.cardUid)
    if (!uid) return finishEnrollment(e, 'failed', 'Device sent an invalid card UID')
    const existing = credentials.findCard(uid)
    if (existing) {
      const owner = users.get(existing.userId)
      return finishEnrollment(e, 'failed', `Card ${uid} is already assigned to ${owner?.name ?? 'another user'}`)
    }
    value = uid
  } else {
    // The device must store the template in the slot we asked for.
    if (Number(body.slot) !== e.slot) {
      return finishEnrollment(e, 'failed', `Device stored slot ${String(body.slot)}, expected ${e.slot}`)
    }
    value = String(e.slot)
  }

  const cred = credentials.create({
    userId: e.userId,
    kind: e.kind,
    deviceId: e.kind === 'fingerprint' ? deviceId : null,
    value,
    label: null,
  })
  finishEnrollment(e, 'completed', e.kind === 'card' ? `Card ${value} registered` : `Fingerprint stored in slot ${value}`, cred.id)
}

function onAccessRequest(deviceId: string, body: Record<string, unknown>): void {
  devices.touch(deviceId)
  const requestId = typeof body.requestId === 'string' ? body.requestId : null
  const method = body.method === 'card' || body.method === 'fingerprint' ? body.method : null

  const deny = (reason: string, userId: number | null = null, data: Record<string, unknown> = {}) => {
    send(deviceId, 'access/response', { requestId, granted: false, reason })
    log('warn', 'access.denied', `Access denied on ${deviceId}: ${reason}`, { deviceId, userId, data: { method, ...data } })
  }

  if (!method) return deny('Unknown method')

  let cred
  let presented: Record<string, unknown>
  if (method === 'card') {
    const uid = normalizeCardUid(body.cardUid)
    if (!uid) return deny('Invalid card UID')
    presented = { cardUid: uid }
    cred = credentials.findCard(uid)
    if (!cred) return deny(`Unknown card ${uid}`, null, presented)
  } else {
    const slot = Number(body.slot)
    if (!Number.isInteger(slot)) return deny('Invalid fingerprint slot')
    presented = { slot }
    cred = credentials.findFingerprint(deviceId, slot)
    if (!cred) return deny(`Unknown fingerprint slot ${slot}`, null, presented)
  }

  const user = users.get(cred.userId)
  if (!user) return deny('Credential has no user', null, presented)
  if (!user.active) return deny(`${user.name} is deactivated`, user.id, presented)

  send(deviceId, 'access/response', { requestId, granted: true, user: user.name })
  log('info', 'access.granted', `${user.name} entered via ${method} on ${deviceId}`, {
    deviceId,
    userId: user.id,
    data: { method, credentialId: cred.id, ...presented },
  })
}

function onDeviceLog(deviceId: string, body: Record<string, unknown>): void {
  const level: EventLevel = body.level === 'warn' || body.level === 'error' ? body.level : 'info'
  const message = typeof body.message === 'string' ? body.message.slice(0, 500) : '(no message)'
  const { level: _l, message: _m, ...data } = body
  log(level, 'device.log', `${deviceId}: ${message}`, { deviceId, data: Object.keys(data).length ? data : null })
}

// ---- server → device ------------------------------------------------------

const timers = new Map<string, NodeJS.Timeout>()

function finishEnrollment(e: Enrollment, status: Enrollment['status'], message: string, credentialId?: number): void {
  clearTimeout(timers.get(e.id))
  timers.delete(e.id)
  const updated = enrollments.update(e.id, { status, message, credentialId })!
  publish({ type: 'enrollment', enrollment: updated })
  if (status === 'timeout' || status === 'cancelled') send(e.deviceId, 'enroll/cancel', { enrollmentId: e.id })
  const user = users.get(e.userId)
  log(status === 'completed' ? 'info' : 'warn', `enroll.${status}`,
    `${e.kind === 'card' ? 'Card' : 'Fingerprint'} enrollment for ${user?.name ?? `user #${e.userId}`} on ${e.deviceId}: ${message}`,
    { deviceId: e.deviceId, userId: e.userId, data: { enrollmentId: e.id, credentialId: credentialId ?? null } })
}

export class EnrollError extends Error {
  readonly status: 400 | 404 | 409 | 503
  constructor(status: 400 | 404 | 409 | 503, message: string) {
    super(message)
    this.status = status
  }
}

/** Puts a reader into enrollment mode for one user. Resolves once the request is sent. */
export function startEnrollment(userId: number, deviceId: string, kind: CredentialKind): Enrollment {
  if (!connected) throw new EnrollError(503, 'Not connected to the MQTT broker')
  const user = users.get(userId)
  if (!user) throw new EnrollError(404, 'User not found')
  const device = devices.get(deviceId)
  if (!device) throw new EnrollError(404, 'Device not found')
  if (!device.online) throw new EnrollError(409, `Device ${deviceId} is offline`)
  if (enrollments.pendingForDevice(deviceId)) throw new EnrollError(409, `Device ${deviceId} is already enrolling`)

  let slot: number | null = null
  if (kind === 'fingerprint') {
    slot = credentials.freeFingerprintSlot(deviceId, config.fingerprintCapacity)
    if (slot === null) throw new EnrollError(409, `Fingerprint sensor on ${deviceId} is full`)
  }

  const e = enrollments.create({ id: randomUUID(), userId, deviceId, kind, slot })
  send(deviceId, 'enroll/start', {
    enrollmentId: e.id,
    kind,
    ...(slot !== null && { slot }),
    timeoutMs: config.enrollTimeoutMs,
  })
  timers.set(e.id, setTimeout(() => {
    const cur = enrollments.get(e.id)
    if (cur?.status === 'pending') finishEnrollment(cur, 'timeout', 'Device did not finish in time')
  }, config.enrollTimeoutMs))

  log('info', 'enroll.started', `Waiting for ${user.name} to present a ${kind} on ${deviceId}`, {
    deviceId, userId, data: { enrollmentId: e.id, slot },
  })
  publish({ type: 'enrollment', enrollment: e })
  return e
}

export function cancelEnrollment(id: string): Enrollment | undefined {
  const e = enrollments.get(id)
  if (e?.status === 'pending') finishEnrollment(e, 'cancelled', 'Cancelled from the web UI')
  return enrollments.get(id)
}

/** Frees the template slot on the sensor when a fingerprint credential is removed. */
export function deleteFingerprintOnDevice(deviceId: string, slot: number): void {
  send(deviceId, 'fingerprint/delete', { slot: Number(slot) })
}

export async function closeMqtt(): Promise<void> {
  await client.endAsync()
}
