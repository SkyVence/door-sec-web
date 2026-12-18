// Runtime configuration, read once from the environment.

function int(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number.parseInt(raw, 10)
  if (!Number.isFinite(n)) throw new Error(`${name} must be an integer, got "${raw}"`)
  return n
}

export const config = {
  /** HTTP listen address. Loopback by default: nginx proxies /api to it. */
  host: process.env.API_HOST ?? '127.0.0.1',
  port: int('API_PORT', 8787),
  /** SQLite database file. */
  dbPath: process.env.DB_PATH ?? './data/door-sec.db',
  mqtt: {
    url: process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883',
    username: process.env.MQTT_USERNAME || undefined,
    password: process.env.MQTT_PASSWORD || undefined,
    /** Root of every topic, e.g. doorsec/devices/<id>/status. */
    prefix: process.env.MQTT_PREFIX ?? 'doorsec',
  },
  /** How long a device has to finish an enrollment before it is abandoned. */
  enrollTimeoutMs: int('ENROLL_TIMEOUT_SECONDS', 60) * 1000,
  /** Template slots on the fingerprint sensor (R503/AS608 hold 200). */
  fingerprintCapacity: int('FINGERPRINT_CAPACITY', 200),
} as const
