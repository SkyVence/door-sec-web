// Admin accounts (email + password) and cookie sessions for the web UI.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { db } from './db.ts'
import { log } from './bus.ts'

const COOKIE = 'door_sec_session'
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000
export const MIN_PASSWORD_LENGTH = 10
// Secure cookies need HTTPS; browsers still accept them on http://localhost.
const SECURE_COOKIE = process.env.COOKIE_SECURE !== 'false'

export interface Admin {
  id: number
  email: string
  passwordChangedAt: string
}

// ---- password hashing (scrypt, N=2^15) -------------------------------------

const N = 32768, R = 8, P = 1, KEYLEN = 64

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, N, R, P)
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$')
  if (algo !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64')
  const key = await derive(password, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p))
  return key.length === expected.length && timingSafeEqual(key, expected)
}

// Verified against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'))

export function checkPasswordPolicy(password: unknown): string | null {
  if (typeof password !== 'string') return 'Password is required'
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
  if (password.length > 256) return 'Password is too long'
  return null
}

// ---- admin store ------------------------------------------------------------

type Row = Record<string, unknown>
const toAdmin = (r: Row): Admin => ({
  id: Number(r.id),
  email: String(r.email),
  passwordChangedAt: String(r.password_changed_at),
})

export const admins = {
  byEmail(email: string): (Admin & { passwordHash: string }) | undefined {
    const r = db.prepare('SELECT * FROM admins WHERE email = ?').get(email.trim()) as Row | undefined
    return r && { ...toAdmin(r), passwordHash: String(r.password_hash) }
  },
  byId(id: number): (Admin & { passwordHash: string }) | undefined {
    const r = db.prepare('SELECT * FROM admins WHERE id = ?').get(id) as Row | undefined
    return r && { ...toAdmin(r), passwordHash: String(r.password_hash) }
  },
  count(): number {
    return Number((db.prepare('SELECT COUNT(*) AS n FROM admins').get() as Row).n)
  },
  async create(email: string, password: string): Promise<Admin> {
    const r = db
      .prepare('INSERT INTO admins (email, password_hash) VALUES (?, ?) RETURNING *')
      .get(email.trim().toLowerCase(), await hashPassword(password)) as Row
    return toAdmin(r)
  },
  /** Sets a new password and signs the admin out everywhere except `keepSession`. */
  async setPassword(id: number, password: string, keepSession?: string): Promise<void> {
    db.prepare(
      `UPDATE admins SET password_hash = ?, password_changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).run(await hashPassword(password), id)
    db.prepare('DELETE FROM sessions WHERE admin_id = ? AND token_hash IS NOT ?').run(
      id,
      keepSession ? sha256(keepSession) : null,
    )
  },
}

// ---- sessions ---------------------------------------------------------------

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

function createSession(adminId: number): string {
  const token = randomBytes(32).toString('base64url')
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
  db.prepare('INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, ?, ?)').run(
    sha256(token),
    adminId,
    Date.now() + SESSION_TTL_MS,
  )
  return token
}

function sessionAdmin(token: string | undefined): Admin | undefined {
  if (!token) return undefined
  const r = db
    .prepare(
      `SELECT a.* FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(sha256(token), Date.now()) as Row | undefined
  return r && toAdmin(r)
}

function setSessionCookie(c: Context, token: string) {
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: SECURE_COOKIE,
    sameSite: 'Strict',
    path: '/api',
    maxAge: SESSION_TTL_MS / 1000,
  })
}

// ---- login throttling -------------------------------------------------------

const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURES = 8
const failures = new Map<string, number[]>()

function recentFailures(key: string): number {
  const now = Date.now()
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS)
  failures.set(key, list)
  return list.length
}
const recordFailure = (key: string) => failures.set(key, [...(failures.get(key) ?? []), Date.now()])

// nginx sets X-Forwarded-For to the real client address (it overwrites, not appends).
const clientIp = (c: Context) => c.req.header('x-forwarded-for') ?? 'local'

// ---- middleware & routes ----------------------------------------------------

export type AuthEnv = { Variables: { admin: Admin; sessionToken: string } }

/**
 * Requires a valid session for everything except the public routes. State-changing
 * requests must also carry X-Requested-With, which a cross-site form cannot send
 * (on top of the SameSite=Strict cookie).
 */
export const requireAdmin: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const path = c.req.path
  if (path === '/api/health' || path === '/api/auth/login') return next()
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('x-requested-with') !== 'door-sec') {
    return c.json({ error: 'Missing X-Requested-With header' }, 403)
  }
  const token = getCookie(c, COOKIE)
  const admin = sessionAdmin(token)
  if (!admin || !token) return c.json({ error: 'Not signed in' }, 401)
  c.set('admin', admin)
  c.set('sessionToken', token)
  return next()
}

export const authRoutes = new Hono<AuthEnv>()

authRoutes.post('/login', async (c) => {
  if (c.req.header('x-requested-with') !== 'door-sec') return c.json({ error: 'Missing X-Requested-With header' }, 403)
  const b = (await c.req.json().catch(() => ({}))) as { email?: unknown; password?: unknown }
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''
  const password = typeof b.password === 'string' ? b.password : ''
  const ip = clientIp(c)

  if (recentFailures(`ip:${ip}`) >= MAX_FAILURES || recentFailures(`email:${email}`) >= MAX_FAILURES) {
    log('warn', 'auth.throttled', `Too many failed sign-ins for ${email || '(blank)'} from ${ip}`)
    return c.json({ error: 'Too many failed attempts. Try again in 15 minutes.' }, 429)
  }

  const admin = email ? admins.byEmail(email) : undefined
  const ok = await verifyPassword(password, admin?.passwordHash ?? (await DUMMY_HASH))
  if (!admin || !ok) {
    recordFailure(`ip:${ip}`)
    recordFailure(`email:${email}`)
    log('warn', 'auth.failed', `Failed sign-in for ${email || '(blank)'} from ${ip}`)
    return c.json({ error: 'Wrong email or password' }, 401)
  }

  failures.delete(`email:${email}`)
  setSessionCookie(c, createSession(admin.id))
  log('info', 'auth.login', `${admin.email} signed in from ${ip}`)
  return c.json({ id: admin.id, email: admin.email })
})

authRoutes.post('/logout', (c) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(c.get('sessionToken')))
  deleteCookie(c, COOKIE, { path: '/api', secure: SECURE_COOKIE })
  log('info', 'auth.logout', `${c.get('admin').email} signed out`)
  return c.body(null, 204)
})

authRoutes.get('/me', (c) => {
  const { id, email } = c.get('admin')
  return c.json({ id, email })
})

authRoutes.post('/password', async (c) => {
  const admin = c.get('admin')
  const b = (await c.req.json().catch(() => ({}))) as { currentPassword?: unknown; newPassword?: unknown }
  const full = admins.byId(admin.id)!
  if (typeof b.currentPassword !== 'string' || !(await verifyPassword(b.currentPassword, full.passwordHash))) {
    log('warn', 'auth.password_failed', `${admin.email} entered a wrong current password when changing it`)
    return c.json({ error: 'Current password is wrong' }, 400)
  }
  const problem = checkPasswordPolicy(b.newPassword)
  if (problem) return c.json({ error: problem }, 400)
  if (b.newPassword === b.currentPassword) return c.json({ error: 'New password must be different' }, 400)

  await admins.setPassword(admin.id, b.newPassword as string, c.get('sessionToken'))
  log('warn', 'auth.password_changed', `${admin.email} changed their password; other sessions were signed out`)
  return c.body(null, 204)
})
