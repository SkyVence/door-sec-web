// In-process fan-out to the UI's live stream, plus the audit-log helper.
import { EventEmitter } from 'node:events'
import { events } from './db.ts'
import type { EventLevel, StreamMessage } from './types.ts'

const emitter = new EventEmitter()
emitter.setMaxListeners(0)

export function publish(msg: StreamMessage): void {
  emitter.emit('msg', msg)
}

export function subscribe(fn: (msg: StreamMessage) => void): () => void {
  emitter.on('msg', fn)
  return () => emitter.off('msg', fn)
}

/** Writes an audit event and pushes it to connected UIs. */
export function log(
  level: EventLevel,
  type: string,
  message: string,
  extra: { deviceId?: string | null; userId?: number | null; data?: Record<string, unknown> | null } = {},
): void {
  const event = events.insert({ level, type, message, ...extra })
  publish({ type: 'event', event })
  const line = `[${event.ts}] ${level.toUpperCase()} ${type}: ${message}`
  if (level === 'error') console.error(line)
  else console.log(line)
}
