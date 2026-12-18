# door-sec API

A small HTTP API plus an MQTT bridge to the door readers (ESP32 + NFC reader +
fingerprint sensor). It stores users, credentials, readers and an audit log in
SQLite, and the web UI in `src/` talks to it under `/api`.

## Running locally

```sh
pnpm install
pnpm broker          # Mosquitto in Docker on 127.0.0.1:1883
pnpm api:dev         # API on 127.0.0.1:8787 (restarts on change)
pnpm dev             # web UI; Vite proxies /api to the API
pnpm api:sim         # fake reader "door-sim" — type `help` for commands
pnpm api:admin set-password you@example.com   # create/reset a local admin login
```

Node 24+ runs the TypeScript directly; there is no build step for the API.

## Configuration (environment, or `.env`)

| Variable | Default | |
| --- | --- | --- |
| `API_HOST` / `API_PORT` | `127.0.0.1` / `8787` | Keep on loopback; nginx proxies it. |
| `DB_PATH` | `./data/door-sec.db` | SQLite file. |
| `MQTT_URL` | `mqtt://127.0.0.1:1883` | Use `mqtts://` if the broker is remote. |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | – | The API's broker login. |
| `MQTT_PREFIX` | `doorsec` | Topic root. |
| `ENROLL_TIMEOUT_SECONDS` | `60` | How long a reader has to finish an enrollment. |
| `FINGERPRINT_CAPACITY` | `200` | Template slots on the sensor (R503/AS608: 200). |

## Admin accounts

The web UI and every `/api` route except `/api/health` require signing in.
Passwords are hashed with scrypt; sessions are random tokens in an `HttpOnly`,
`Secure`, `SameSite=Strict` cookie (7 days), and only their SHA-256 is stored.
Mutating requests must send `X-Requested-With: door-sec`. Sign-in is throttled
to 8 failures per 15 minutes per IP and per email. Changing the password (account
menu → *Change password*) signs out every other session.

On the server, manage accounts with `door-sec-admin list | set-password <email> |
ensure <email>` (`set-password` also resets a forgotten password).

## HTTP API

| Method & path | |
| --- | --- |
| `GET /api/health` | `{ok, mqtt}` (public) |
| `POST /api/auth/login` `{email, password}` | Sets the session cookie |
| `POST /api/auth/logout`, `GET /api/auth/me` | |
| `POST /api/auth/password` `{currentPassword, newPassword}` | Min. 10 characters |
| `GET /api/users` | Users with their credentials |
| `POST /api/users` `{name, email?}` | Create |
| `PATCH /api/users/:id` `{name?, email?, active?}` | Update; `active:false` blocks every credential |
| `DELETE /api/users/:id` | Delete with credentials (fingerprints are wiped from the sensor) |
| `PATCH /api/credentials/:id` `{label}` / `DELETE` | Label / revoke |
| `POST /api/enrollments` `{userId, deviceId, kind}` | Put a reader in enrollment mode (`kind`: `card` \| `fingerprint`) → `202` |
| `GET /api/enrollments/:id`, `POST /api/enrollments/:id/cancel` | Poll / cancel |
| `GET /api/devices`, `PATCH /api/devices/:id` `{name}`, `DELETE` | Readers |
| `GET /api/events?limit&before&type` | Audit log, newest first (`type` is a prefix, e.g. `access.`) |
| `GET /api/stream` | Server-sent events: live log, device and enrollment updates |

## MQTT protocol (what the ESP32 firmware must implement)

All payloads are JSON. `<id>` is the reader's id (`[A-Za-z0-9_-]{1,64}`); in
production it is also its broker username, and the ACL in
`mosquitto/door-sec.acl` confines it to `doorsec/devices/<id>/…`.

**Reader → server**

| Topic | Payload |
| --- | --- |
| `doorsec/devices/<id>/status` (retained) | `{"online": true, "fw": "1.0.0", ...}` on connect; set the **last will** to `{"online": false}` retained |
| `doorsec/devices/<id>/enroll/progress` | `{"enrollmentId": "...", "message": "Place finger again"}` (optional, shown live in the UI) |
| `doorsec/devices/<id>/enroll/result` | card: `{"enrollmentId", "ok": true, "cardUid": "04A21B7C"}`  fingerprint: `{"enrollmentId", "ok": true, "slot": 3}`  failure: `{"enrollmentId", "ok": false, "error": "..."}` |
| `doorsec/devices/<id>/access/request` | `{"requestId": "...", "method": "card", "cardUid": "04A21B7C"}` or `{"requestId", "method": "fingerprint", "slot": 3}` |
| `doorsec/devices/<id>/log` | `{"level": "info"\|"warn"\|"error", "message": "Door forced open", ...}` |

**Server → reader**

| Topic | Payload |
| --- | --- |
| `doorsec/devices/<id>/enroll/start` | `{"enrollmentId", "kind": "card"\|"fingerprint", "slot": 3, "timeoutMs": 60000}` — store a fingerprint template **in exactly that slot** |
| `doorsec/devices/<id>/enroll/cancel` | `{"enrollmentId"}` — leave enrollment mode |
| `doorsec/devices/<id>/access/response` | `{"requestId", "granted": true, "user": "Alice"}` or `{"requestId", "granted": false, "reason": "..."}` — open the door only on `granted: true` and a matching `requestId` |
| `doorsec/devices/<id>/fingerprint/delete` | `{"slot": 3}` — delete that template from the sensor |

Use QoS 1 and a persistent session (`clean_session=false`, fixed client id) so
`fingerprint/delete` is still delivered after the reader was offline.

Card UIDs may be sent with or without separators (`04:a2:1b:7c` → `04A21B7C`).
Note that a plain UID is easy to clone; for stronger card security move to
DESFire/NTAG 424 authenticated reads later.

## Deploying

`deploy.sh` (run by the GitHub workflow on push to `main`) builds the UI and the
API bundle (`pnpm build:api` → `api/dist/index.mjs`), copies them over, and runs
`server/install-api.sh` on the device, which:

- installs a pinned, checksum-verified Node.js into `/opt/door-sec/node`;
- installs Mosquitto with `mosquitto/door-sec.conf` + `door-sec.acl` (no anonymous
  access), and on first run generates the API's broker login into
  `/etc/door-sec/api.env`;
- runs `door-sec-api.service` as the `door-sec` user, data in `/var/lib/door-sec`;
- creates the first admin from the `ADMIN_EMAIL` variable / `ADMIN_PASSWORD`
  secret **only if it does not exist**, so a password changed in the UI survives
  redeploys.

Add a reader's broker login on the device:
`mosquitto_passwd /etc/mosquitto/passwd <device-id> && systemctl reload mosquitto`.
