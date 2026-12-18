// Shapes shared by the API and the web UI (src/api.ts imports these).

export type CredentialKind = 'card' | 'fingerprint'
export type EnrollmentStatus = 'pending' | 'completed' | 'failed' | 'cancelled' | 'timeout'
export type EventLevel = 'info' | 'warn' | 'error'

export interface User {
  id: number
  name: string
  email: string | null
  active: boolean
  createdAt: string
}

export interface Credential {
  id: number
  userId: number
  kind: CredentialKind
  /** Fingerprints live on one sensor; cards are valid on every reader. */
  deviceId: string | null
  /** Card UID (hex) or fingerprint template slot. */
  value: string
  label: string | null
  createdAt: string
}

export interface Device {
  id: string
  name: string | null
  online: boolean
  info: Record<string, unknown> | null
  lastSeen: string | null
}

export interface Enrollment {
  id: string
  userId: number
  deviceId: string
  kind: CredentialKind
  slot: number | null
  status: EnrollmentStatus
  message: string | null
  credentialId: number | null
  createdAt: string
  updatedAt: string
}

export interface LogEvent {
  id: number
  ts: string
  level: EventLevel
  type: string
  deviceId: string | null
  userId: number | null
  userName: string | null
  message: string
  data: Record<string, unknown> | null
}

/** Pushed to the UI over /api/stream. */
export type StreamMessage =
  | { type: 'event'; event: LogEvent }
  | { type: 'enrollment'; enrollment: Enrollment }
  | { type: 'device'; device: Device }
