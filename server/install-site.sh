#!/usr/bin/env bash
# Runs on the target device (as root) during deploy. Installs the door-sec
# nginx site bound to this device's Tailscale address, with a Tailscale-issued
# HTTPS certificate and a weekly renewal timer. Idempotent.
#
# Usage: install-site.sh <staging dir containing nginx/ and server/>
set -euo pipefail

readonly SRC="${1:?Usage: install-site.sh <staging dir>}"
readonly SITE=door-sec

# nginx binds to the Tailscale IPs, which only exist once tailscaled is up.
# Allow binding before then so nginx still starts at boot.
cat >/etc/sysctl.d/60-door-sec-nonlocal-bind.conf <<'EOF'
net.ipv4.ip_nonlocal_bind = 1
net.ipv6.ip_nonlocal_bind = 1
EOF
sysctl -q -p /etc/sysctl.d/60-door-sec-nonlocal-bind.conf

# Certificate, plus weekly renewal.
install -m 0755 "${SRC}/server/renew-cert.sh" /usr/local/sbin/door-sec-renew-cert
install -m 0644 "${SRC}/server/door-sec-cert.service" "${SRC}/server/door-sec-cert.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now door-sec-cert.timer
/usr/local/sbin/door-sec-renew-cert

fqdn="$(/usr/local/sbin/door-sec-renew-cert --print-fqdn)"
ipv4="$(tailscale ip -4)"
ipv6="$(tailscale ip -6)"

# Render the site with this device's Tailscale name and addresses.
install -d /etc/nginx/snippets /etc/nginx/sites-available /etc/nginx/sites-enabled
install -m 0644 "${SRC}/nginx/snippets/door-sec-headers.conf" /etc/nginx/snippets/
sed -e "s/__TS_FQDN__/${fqdn}/g" \
    -e "s/__TS_IPV4__/${ipv4}/g" \
    -e "s/__TS_IPV6__/${ipv6}/g" \
    "${SRC}/nginx/sites-available/${SITE}.conf" >"/etc/nginx/sites-available/${SITE}"
ln -sfn "/etc/nginx/sites-available/${SITE}" "/etc/nginx/sites-enabled/${SITE}"

echo "door-sec site configured for https://${fqdn} (${ipv4}, ${ipv6})"
