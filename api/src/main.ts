import { serve } from '@hono/node-server'
import { config } from './config.ts'
import { app } from './app.ts'
import { closeMqtt } from './mqtt.ts'
import { db } from './db.ts'

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`door-sec API listening on http://${info.address}:${info.port}/api`)
})

async function shutdown() {
  server.close()
  await closeMqtt()
  db.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
