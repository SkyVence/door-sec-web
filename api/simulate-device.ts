// Fake door reader that speaks the same MQTT protocol as the ESP32 will.
// Lets you exercise enrollment and access checks before the hardware exists.
//
//   pnpm api:sim [deviceId]
//
// Then type in the terminal:
//   card <UID>       tap a card (during enrollment it registers, otherwise it requests access)
//   finger <slot>    present an enrolled finger (enrollment uses the slot the server chose)
//   fail             fail the current enrollment
//   log <message>    send a device log line
//   quit
import { createInterface } from 'node:readline/promises'
import { randomUUID } from 'node:crypto'
import mqtt from 'mqtt'

const id = process.argv[2] ?? 'door-sim'
const prefix = process.env.MQTT_PREFIX ?? 'doorsec'
const base = `${prefix}/devices/${id}`

const client = mqtt.connect(process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883', {
  username: process.env.MQTT_USERNAME || undefined,
  password: process.env.MQTT_PASSWORD || undefined,
  clientId: `sim-${id}`,
  will: { topic: `${base}/status`, payload: Buffer.from(JSON.stringify({ online: false })), qos: 1, retain: true },
})

type Enrolling = { enrollmentId: string; kind: 'card' | 'fingerprint'; slot?: number }
let enrolling: Enrolling | null = null
const send = (sub: string, body: object, retain = false) =>
  client.publish(`${base}/${sub}`, JSON.stringify(body), { qos: 1, retain })

client.on('connect', () => {
  console.log(`[${id}] connected`)
  client.subscribe(`${base}/+`, { qos: 1 })
  client.subscribe(`${base}/+/+`, { qos: 1 })
  send('status', { online: true, fw: 'simulator', rssi: -50 }, true)
})

client.on('message', (topic, payload) => {
  const sub = topic.slice(base.length + 1)
  const body = JSON.parse(payload.toString())
  if (sub === 'enroll/start') {
    enrolling = body
    console.log(`\n>> ENROLL ${body.kind}${body.slot ? ` into slot ${body.slot}` : ''} — ` +
      (body.kind === 'card' ? 'type "card <UID>"' : 'type "finger"'))
    send('enroll/progress', { enrollmentId: body.enrollmentId,
      message: body.kind === 'card' ? 'Tap the card on the reader' : 'Place finger on the sensor' })
  } else if (sub === 'enroll/cancel') {
    if (enrolling?.enrollmentId === body.enrollmentId) enrolling = null
    console.log('\n>> enrollment cancelled by server')
  } else if (sub === 'access/response') {
    console.log(`\n>> ${body.granted ? `GRANTED — welcome ${body.user}` : `DENIED — ${body.reason}`}`)
  } else if (sub === 'fingerprint/delete') {
    console.log(`\n>> delete fingerprint template in slot ${body.slot}`)
  }
})

const rl = createInterface({ input: process.stdin, output: process.stdout })
for await (const line of rl) {
  const [cmd, arg, ...rest] = line.trim().split(/\s+/)
  if (cmd === 'quit') break
  const e = enrolling as Enrolling | null // set from the message handler
  if (cmd === 'card' && arg) {
    if (e?.kind === 'card') {
      send('enroll/result', { enrollmentId: e.enrollmentId, ok: true, cardUid: arg })
      enrolling = null
    } else send('access/request', { requestId: randomUUID(), method: 'card', cardUid: arg })
  } else if (cmd === 'finger') {
    if (e?.kind === 'fingerprint') {
      send('enroll/progress', { enrollmentId: e.enrollmentId, message: 'Remove finger, then place it again' })
      await new Promise((r) => setTimeout(r, 800))
      send('enroll/result', { enrollmentId: e.enrollmentId, ok: true, slot: e.slot })
      enrolling = null
    } else send('access/request', { requestId: randomUUID(), method: 'fingerprint', slot: Number(arg) })
  } else if (cmd === 'fail' && e) {
    send('enroll/result', { enrollmentId: e.enrollmentId, ok: false, error: 'Fingerprints did not match' })
    enrolling = null
  } else if (cmd === 'log') {
    send('log', { message: [arg, ...rest].join(' ') })
  } else {
    console.log('commands: card <UID> | finger [slot] | fail | log <msg> | quit')
  }
}
send('status', { online: false }, true)
await client.endAsync()
process.exit(0)
