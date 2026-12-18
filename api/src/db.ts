// SQLite storage (node:sqlite, no native addon needed).
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { config } from './config.ts'
import type {
  Credential,
  CredentialKind,
  Device,
  Enrollment,
  EnrollmentStatus,
  EventLevel,
  LogEvent,
  User,
} from './types.ts'

mkdirSync(dirname(config.dbPath), { recursive: true })
export const db = new DatabaseSync(config.dbPath)

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A card UID is global; a fingerprint is a template slot on one sensor.
CREATE TABLE IF NOT EXISTS credentials (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('card', 'fingerprint')),
  device_id   TEXT,
  value       TEXT NOT NULL,
  label       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS credentials_card ON credentials(value) WHERE kind = 'card';
CREATE UNIQUE INDEX IF NOT EXISTS credentials_fp ON credentials(device_id, value) WHERE kind = 'fingerprint';

CREATE TABLE IF NOT EXISTS devices (
  id          TEXT PRIMARY KEY,
  name        TEXT,
  online      INTEGER NOT NULL DEFAULT 0,
  info        TEXT,
  last_seen   TEXT
);

CREATE TABLE IF NOT EXISTS enrollments (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,
  slot          INTEGER,
  status        TEXT NOT NULL,
  message       TEXT,
  credential_id INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  ts          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  level       TEXT NOT NULL,
  type        TEXT NOT NULL,
  device_id   TEXT,
  user_id     INTEGER,
  message     TEXT NOT NULL,
  data        TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events(id DESC);

CREATE TABLE IF NOT EXISTS admins (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  password_changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Only a SHA-256 of the session token is stored, so a leaked database cannot log anyone in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  admin_id    INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`)

// Anything still pending belongs to a previous process and can never finish.
db.exec(`UPDATE enrollments SET status = 'failed', message = 'Server restarted'
         WHERE status = 'pending'`)

type Row = Record<string, unknown>

const toUser = (r: Row): User => ({
  id: Number(r.id),
  name: String(r.name),
  email: (r.email as string | null) ?? null,
  active: r.active === 1,
  createdAt: String(r.created_at),
})

const toCredential = (r: Row): Credential => ({
  id: Number(r.id),
  userId: Number(r.user_id),
  kind: r.kind as CredentialKind,
  deviceId: (r.device_id as string | null) ?? null,
  value: String(r.value),
  label: (r.label as string | null) ?? null,
  createdAt: String(r.created_at),
})

const toDevice = (r: Row): Device => ({
  id: String(r.id),
  name: (r.name as string | null) ?? null,
  online: r.online === 1,
  info: r.info ? (JSON.parse(String(r.info)) as Record<string, unknown>) : null,
  lastSeen: (r.last_seen as string | null) ?? null,
})

const toEnrollment = (r: Row): Enrollment => ({
  id: String(r.id),
  userId: Number(r.user_id),
  deviceId: String(r.device_id),
  kind: r.kind as CredentialKind,
  slot: r.slot == null ? null : Number(r.slot),
  status: r.status as EnrollmentStatus,
  message: (r.message as string | null) ?? null,
  credentialId: r.credential_id == null ? null : Number(r.credential_id),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
})

const toEvent = (r: Row): LogEvent => ({
  id: Number(r.id),
  ts: String(r.ts),
  level: r.level as EventLevel,
  type: String(r.type),
  deviceId: (r.device_id as string | null) ?? null,
  userId: r.user_id == null ? null : Number(r.user_id),
  userName: (r.user_name as string | null) ?? null,
  message: String(r.message),
  data: r.data ? (JSON.parse(String(r.data)) as Record<string, unknown>) : null,
})

// ---- users ----------------------------------------------------------------

export const users = {
  list(): (User & { credentials: Credential[] })[] {
    const creds = (db.prepare('SELECT * FROM credentials ORDER BY id').all() as Row[]).map(toCredential)
    return (db.prepare('SELECT * FROM users ORDER BY name COLLATE NOCASE').all() as Row[]).map((r) => {
      const u = toUser(r)
      return { ...u, credentials: creds.filter((c) => c.userId === u.id) }
    })
  },
  get(id: number): User | undefined {
    const r = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined
    return r && toUser(r)
  },
  create(name: string, email: string | null): User {
    const r = db
      .prepare('INSERT INTO users (name, email) VALUES (?, ?) RETURNING *')
      .get(name, email) as Row
    return toUser(r)
  },
  update(id: number, patch: { name?: string; email?: string | null; active?: boolean }): User | undefined {
    const cur = users.get(id)
    if (!cur) return undefined
    const r = db
      .prepare('UPDATE users SET name = ?, email = ?, active = ? WHERE id = ? RETURNING *')
      .get(
        patch.name ?? cur.name,
        patch.email === undefined ? cur.email : patch.email,
        (patch.active ?? cur.active) ? 1 : 0,
        id,
      ) as Row
    return toUser(r)
  },
  delete(id: number): boolean {
    return db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0
  },
}

// ---- credentials ----------------------------------------------------------

export const credentials = {
  get(id: number): Credential | undefined {
    const r = db.prepare('SELECT * FROM credentials WHERE id = ?').get(id) as Row | undefined
    return r && toCredential(r)
  },
  forUser(userId: number): Credential[] {
    return (db.prepare('SELECT * FROM credentials WHERE user_id = ?').all(userId) as Row[]).map(toCredential)
  },
  findCard(uid: string): Credential | undefined {
    const r = db.prepare(`SELECT * FROM credentials WHERE kind = 'card' AND value = ?`).get(uid) as Row | undefined
    return r && toCredential(r)
  },
  findFingerprint(deviceId: string, slot: number): Credential | undefined {
    const r = db
      .prepare(`SELECT * FROM credentials WHERE kind = 'fingerprint' AND device_id = ? AND value = ?`)
      .get(deviceId, String(slot)) as Row | undefined
    return r && toCredential(r)
  },
  /** Lowest free template slot on a sensor, also skipping slots held by a pending enrollment. */
  freeFingerprintSlot(deviceId: string, capacity: number): number | null {
    const used = new Set(
      (
        db
          .prepare(
            `SELECT CAST(value AS INTEGER) AS s FROM credentials WHERE kind = 'fingerprint' AND device_id = ?
             UNION SELECT slot FROM enrollments WHERE status = 'pending' AND device_id = ? AND slot IS NOT NULL`,
          )
          .all(deviceId, deviceId) as Row[]
      ).map((r) => Number(r.s)),
    )
    for (let s = 1; s <= capacity; s++) if (!used.has(s)) return s
    return null
  },
  create(c: { userId: number; kind: CredentialKind; deviceId: string | null; value: string; label: string | null }): Credential {
    const r = db
      .prepare('INSERT INTO credentials (user_id, kind, device_id, value, label) VALUES (?, ?, ?, ?, ?) RETURNING *')
      .get(c.userId, c.kind, c.deviceId, c.value, c.label) as Row
    return toCredential(r)
  },
  setLabel(id: number, label: string | null): Credential | undefined {
    db.prepare('UPDATE credentials SET label = ? WHERE id = ?').run(label, id)
    return credentials.get(id)
  },
  delete(id: number): boolean {
    return db.prepare('DELETE FROM credentials WHERE id = ?').run(id).changes > 0
  },
}

// ---- devices --------------------------------------------------------------

export const devices = {
  list(): Device[] {
    return (db.prepare('SELECT * FROM devices ORDER BY id').all() as Row[]).map(toDevice)
  },
  get(id: string): Device | undefined {
    const r = db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Row | undefined
    return r && toDevice(r)
  },
  /** Records a status report; returns the previous online state (undefined if new). */
  upsertStatus(id: string, online: boolean, info: Record<string, unknown> | null): boolean | undefined {
    const prev = devices.get(id)
    db.prepare(
      `INSERT INTO devices (id, online, info, last_seen) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(id) DO UPDATE SET online = excluded.online,
         info = COALESCE(excluded.info, devices.info), last_seen = excluded.last_seen`,
    ).run(id, online ? 1 : 0, info ? JSON.stringify(info) : null)
    return prev?.online
  },
  touch(id: string): void {
    db.prepare(`UPDATE devices SET last_seen = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).run(id)
  },
  rename(id: string, name: string | null): Device | undefined {
    db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(name, id)
    return devices.get(id)
  },
  delete(id: string): boolean {
    return db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes > 0
  },
}

// ---- enrollments ----------------------------------------------------------

export const enrollments = {
  get(id: string): Enrollment | undefined {
    const r = db.prepare('SELECT * FROM enrollments WHERE id = ?').get(id) as Row | undefined
    return r && toEnrollment(r)
  },
  pendingForDevice(deviceId: string): Enrollment | undefined {
    const r = db
      .prepare(`SELECT * FROM enrollments WHERE device_id = ? AND status = 'pending'`)
      .get(deviceId) as Row | undefined
    return r && toEnrollment(r)
  },
  recent(limit = 20): Enrollment[] {
    return (db.prepare('SELECT * FROM enrollments ORDER BY created_at DESC LIMIT ?').all(limit) as Row[]).map(toEnrollment)
  },
  create(e: { id: string; userId: number; deviceId: string; kind: CredentialKind; slot: number | null }): Enrollment {
    const r = db
      .prepare(
        `INSERT INTO enrollments (id, user_id, device_id, kind, slot, status, message)
         VALUES (?, ?, ?, ?, ?, 'pending', 'Waiting for device') RETURNING *`,
      )
      .get(e.id, e.userId, e.deviceId, e.kind, e.slot) as Row
    return toEnrollment(r)
  },
  update(id: string, patch: { status?: EnrollmentStatus; message?: string | null; credentialId?: number }): Enrollment | undefined {
    const cur = enrollments.get(id)
    if (!cur) return undefined
    const r = db
      .prepare(
        `UPDATE enrollments SET status = ?, message = ?, credential_id = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING *`,
      )
      .get(
        patch.status ?? cur.status,
        patch.message === undefined ? cur.message : patch.message,
        patch.credentialId ?? cur.credentialId,
        id,
      ) as Row
    return toEnrollment(r)
  },
}

// ---- event log ------------------------------------------------------------

export const events = {
  insert(e: {
    level: EventLevel
    type: string
    message: string
    deviceId?: string | null
    userId?: number | null
    data?: Record<string, unknown> | null
  }): LogEvent {
    const { id } = db
      .prepare('INSERT INTO events (level, type, device_id, user_id, message, data) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .get(e.level, e.type, e.deviceId ?? null, e.userId ?? null, e.message, e.data ? JSON.stringify(e.data) : null) as Row
    return events.get(Number(id))!
  },
  get(id: number): LogEvent | undefined {
    const r = db
      .prepare('SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?')
      .get(id) as Row | undefined
    return r && toEvent(r)
  },
  /** Newest first. `before` pages backwards by event id. */
  list(q: { limit: number; before?: number; type?: string; deviceId?: string; userId?: number }): LogEvent[] {
    const where: string[] = []
    const args: (string | number)[] = []
    if (q.before) {
      where.push('e.id < ?')
      args.push(q.before)
    }
    if (q.type) {
      where.push('e.type LIKE ?')
      args.push(`${q.type}%`)
    }
    if (q.deviceId) {
      where.push('e.device_id = ?')
      args.push(q.deviceId)
    }
    if (q.userId) {
      where.push('e.user_id = ?')
      args.push(q.userId)
    }
    const sql = `SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.id DESC LIMIT ?`
    return (db.prepare(sql).all(...args, q.limit) as Row[]).map(toEvent)
  },
}
