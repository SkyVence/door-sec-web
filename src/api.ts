import { useEffect, useRef } from 'react'
import type {
  Credential,
  CredentialKind,
  Device,
  Enrollment,
  LogEvent,
  StreamMessage,
  User,
} from '../api/src/types.ts'

export type { Credential, CredentialKind, Device, Enrollment, LogEvent, StreamMessage, User }
export type UserWithCredentials = User & { credentials: Credential[] }

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

let onUnauthorized: () => void = () => {}
/** Called whenever the server says the session is gone (expired, signed out elsewhere). */
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'door-sec' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') onUnauthorized()
    throw new HttpError(res.status, (data as { error?: string }).error ?? `HTTP ${res.status}`)
  }
  return data as T
}

export interface Me {
  id: number
  email: string
}

export const api = {
  me: () => request<Me>('GET', '/auth/me'),
  login: (email: string, password: string) => request<Me>('POST', '/auth/login', { email, password }),
  logout: () => request<void>('POST', '/auth/logout'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('POST', '/auth/password', { currentPassword, newPassword }),
  users: () => request<UserWithCredentials[]>('GET', '/users'),
  createUser: (name: string, email: string) => request<User>('POST', '/users', { name, email }),
  updateUser: (id: number, patch: Partial<Pick<User, 'name' | 'email' | 'active'>>) =>
    request<User>('PATCH', `/users/${id}`, patch),
  deleteUser: (id: number) => request<void>('DELETE', `/users/${id}`),
  labelCredential: (id: number, label: string) => request<Credential>('PATCH', `/credentials/${id}`, { label }),
  revokeCredential: (id: number) => request<void>('DELETE', `/credentials/${id}`),
  devices: () => request<Device[]>('GET', '/devices'),
  renameDevice: (id: string, name: string) => request<Device>('PATCH', `/devices/${encodeURIComponent(id)}`, { name }),
  deleteDevice: (id: string) => request<void>('DELETE', `/devices/${encodeURIComponent(id)}`),
  startEnrollment: (userId: number, deviceId: string, kind: CredentialKind) =>
    request<Enrollment>('POST', '/enrollments', { userId, deviceId, kind }),
  cancelEnrollment: (id: string) => request<Enrollment>('POST', `/enrollments/${id}/cancel`),
  events: (q: { before?: number; type?: string; limit?: number }) => {
    const p = new URLSearchParams()
    if (q.before) p.set('before', String(q.before))
    if (q.type) p.set('type', q.type)
    p.set('limit', String(q.limit ?? 100))
    return request<LogEvent[]>('GET', `/events?${p}`)
  },
  health: () => request<{ ok: boolean; mqtt: boolean }>('GET', '/health'),
}

/** Subscribes to the live server stream for the lifetime of the component. */
export function useStream(onMessage: (m: StreamMessage) => void, onStatus?: (connected: boolean) => void) {
  const handler = useRef(onMessage)
  const status = useRef(onStatus)
  useEffect(() => {
    handler.current = onMessage
    status.current = onStatus
  })
  useEffect(() => {
    const es = new EventSource('/api/stream')
    es.onmessage = (e) => handler.current(JSON.parse(e.data) as StreamMessage)
    es.addEventListener('hello', () => status.current?.(true))
    es.onerror = () => status.current?.(false)
    return () => es.close()
  }, [])
}
