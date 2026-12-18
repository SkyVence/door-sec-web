#!/usr/bin/env bash
# Fetch or renew this device's Tailscale (Let's Encrypt) certificate for its
# MagicDNS name and reload nginx if it changed. Safe to run often: tailscaled
# only asks Let's Encrypt for a new certificate when the current one is close
# to expiry. Installed as /usr/local/sbin/door-sec-renew-cert and run weekly by
# door-sec-cert.timer.
#
# Requires MagicDNS and HTTPS Certificates enabled in the Tailscale admin
# console (DNS page).
set -euo pipefail

readonly TLS_DIR=/etc/nginx/tls
readonly CERT="${TLS_DIR}/door-sec.crt"
readonly KEY="${TLS_DIR}/door-sec.key"

ts_fqdn() {
    local json name
    json="$(tailscale status --json --peers=false)"
    if command -v jq >/dev/null; then
        name="$(jq -r '.Self.DNSName' <<<"${json}")"
    else
        name="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"])' <<<"${json}")"
    fi
    name="${name%.}"
    if [[ -z "${name}" || "${name}" == null ]]; then
        echo "Could not read this device's MagicDNS name; is MagicDNS enabled?" >&2
        return 1
    fi
    printf '%s\n' "${name}"
}

main() {
    local fqdn before after
    fqdn="$(ts_fqdn)"

    install -d -m 0750 "${TLS_DIR}"
    before="$(sha256sum "${CERT}" 2>/dev/null || true)"
    tailscale cert --cert-file "${CERT}" --key-file "${KEY}" "${fqdn}"
    chmod 0644 "${CERT}"
    chmod 0600 "${KEY}"
    after="$(sha256sum "${CERT}")"

    if [[ "${before}" != "${after}" ]] && systemctl is-active --quiet nginx; then
        nginx -t && systemctl reload nginx
    fi
}

if [[ "${1:-}" == --print-fqdn ]]; then
    ts_fqdn
else
    main
fi
