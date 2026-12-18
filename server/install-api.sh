#!/usr/bin/env bash
# Runs on the target device (as root) during deploy, after the API bundle was
# copied to /opt/door-sec/app. Installs a pinned Node.js, Mosquitto with the
# door-sec ACL, the door-sec-api service, and creates the first admin account.
# Idempotent.
#
# Usage: install-api.sh <staging dir>
# Reads optional "ADMIN_EMAIL=..." and "ADMIN_PASSWORD=..." lines on stdin. The
# admin is only created if missing: a password changed in the UI is never reset.
set -euo pipefail

readonly SRC="${1:?Usage: install-api.sh <staging dir>}"
readonly NODE_VERSION=24.18.1
readonly NODE_DIR=/opt/door-sec/node
readonly APP_DIR=/opt/door-sec/app
readonly STATE_DIR=/var/lib/door-sec
readonly ENV_FILE=/etc/door-sec/api.env

admin_email=""
admin_password=""
while IFS= read -r line; do
    case "${line}" in
    ADMIN_EMAIL=*) admin_email="${line#ADMIN_EMAIL=}" ;;
    ADMIN_PASSWORD=*) admin_password="${line#ADMIN_PASSWORD=}" ;;
    esac
done

# --- Node.js (pinned, checksum-verified, private to door-sec) ----------------
if [[ "$("${NODE_DIR}/bin/node" --version 2>/dev/null)" != "v${NODE_VERSION}" ]]; then
    case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    armv7l) arch=armv7l ;;
    *) echo "Unsupported architecture $(uname -m)" >&2; exit 1 ;;
    esac
    tarball="node-v${NODE_VERSION}-linux-${arch}.tar.xz"
    tmp="$(mktemp -d)"
    trap 'rm -rf "${tmp}"' EXIT
    echo "Installing Node.js ${NODE_VERSION} (${arch})"
    curl -fsSLo "${tmp}/${tarball}" "https://nodejs.org/dist/v${NODE_VERSION}/${tarball}"
    curl -fsSLo "${tmp}/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
    (cd "${tmp}" && grep " ${tarball}\$" SHASUMS256.txt | sha256sum -c --quiet -)
    rm -rf "${NODE_DIR}.new"
    mkdir -p "${NODE_DIR}.new"
    tar -xJf "${tmp}/${tarball}" -C "${NODE_DIR}.new" --strip-components=1
    rm -rf "${NODE_DIR}"
    mv "${NODE_DIR}.new" "${NODE_DIR}"
fi

# --- Mosquitto -----------------------------------------------------------------
if ! command -v mosquitto >/dev/null; then
    echo "Installing Mosquitto"
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mosquitto mosquitto-clients
fi
install -d /etc/mosquitto/conf.d
mosquitto_changed=0
for pair in "door-sec.conf:/etc/mosquitto/conf.d/door-sec.conf" "door-sec.acl:/etc/mosquitto/door-sec.acl"; do
    src="${SRC}/mosquitto/${pair%%:*}" dst="${pair#*:}"
    if ! cmp -s "${src}" "${dst}"; then
        install -m 0644 "${src}" "${dst}"
        mosquitto_changed=1
    fi
done
[[ -f /etc/mosquitto/passwd ]] || { install -m 0600 /dev/null /etc/mosquitto/passwd; mosquitto_changed=1; }

# --- service account, config and MQTT login for the API ------------------------
id door-sec >/dev/null 2>&1 || useradd --system --home-dir "${STATE_DIR}" --shell /usr/sbin/nologin door-sec
install -d -o door-sec -g door-sec -m 0750 "${STATE_DIR}"
install -d -m 0755 /etc/door-sec
if [[ ! -f "${ENV_FILE}" ]] || ! grep -q '^MQTT_PASSWORD=' "${ENV_FILE}"; then
    mqtt_password="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)"
    mosquitto_passwd -b /etc/mosquitto/passwd door-sec-api "${mqtt_password}"
    {
        echo "MQTT_URL=mqtt://127.0.0.1:1883"
        echo "MQTT_USERNAME=door-sec-api"
        echo "MQTT_PASSWORD=${mqtt_password}"
    } >>"${ENV_FILE}"
    mosquitto_changed=1
fi
chown root:door-sec "${ENV_FILE}"
chmod 0640 "${ENV_FILE}"
chown mosquitto:mosquitto /etc/mosquitto/passwd
chmod 0600 /etc/mosquitto/passwd

systemctl enable --quiet mosquitto
if ((mosquitto_changed)); then systemctl restart mosquitto; fi

# --- first admin ----------------------------------------------------------------
run_as_api() {
    runuser -u door-sec -- env DB_PATH="${STATE_DIR}/door-sec.db" "${NODE_DIR}/bin/node" "${APP_DIR}/index.mjs" "$@"
}
if [[ -n "${admin_email}" && -n "${admin_password}" ]]; then
    printf '%s' "${admin_password}" | run_as_api admin ensure "${admin_email}"
else
    echo "ADMIN_EMAIL/ADMIN_PASSWORD not provided; skipping admin bootstrap."
fi
run_as_api admin list | grep -q . || echo "WARNING: no admin account exists. Create one with: door-sec-admin set-password <email>" >&2

# Convenience wrapper for account maintenance on the box.
cat >/usr/local/sbin/door-sec-admin <<SH
#!/bin/sh
exec runuser -u door-sec -- env DB_PATH=${STATE_DIR}/door-sec.db ${NODE_DIR}/bin/node ${APP_DIR}/index.mjs admin "\$@"
SH
chmod 0755 /usr/local/sbin/door-sec-admin

# --- API service -----------------------------------------------------------------
install -m 0644 "${SRC}/server/door-sec-api.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --quiet door-sec-api
systemctl restart door-sec-api

for _ in $(seq 1 20); do
    if health="$(curl -fsS http://127.0.0.1:8787/api/health 2>/dev/null)"; then
        echo "door-sec API is up: ${health}"
        exit 0
    fi
    sleep 0.5
done
echo "door-sec API did not become healthy; recent logs:" >&2
journalctl -u door-sec-api -n 40 --no-pager >&2
exit 1
