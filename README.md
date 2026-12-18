# door-sec

Door access control: ESP32 readers (NFC + fingerprint) talk MQTT to a small
API, and a web UI manages users, registers cards/fingerprints and shows the
activity log.

- `src/` — web UI (React + Vite), served by nginx on the tailnet
- `api/` — HTTP API + MQTT bridge + SQLite; see [api/README.md](api/README.md)
  for setup and the MQTT protocol the firmware must speak
- `mosquitto/` — broker configs (dev and production with per-reader ACLs)

Quick start: `pnpm install && pnpm broker && pnpm api:dev`, then `pnpm dev` and
`pnpm api:sim` in other terminals.
