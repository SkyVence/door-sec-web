#!/usr/bin/env bash

readonly SERVER_TAILNET="${DEVICE:?Set the GitHub Actions variable DEVICE to the tailnet device name}"
readonly SERVER_USER="root"
readonly DEPLOY_TARGET="${SERVER_USER}@${SERVER_TAILNET}"
# Tailscale SSH authenticates both ends over the tailnet, so no key or pinned
# known_hosts is needed; just accept the host key on first connect.
readonly SSH_CMD="ssh -o StrictHostKeyChecking=accept-new"
# Site templates and setup scripts are staged here, then installed by
# server/install-site.sh on the target.
readonly STAGING_DIR="/opt/door-sec"

copy() {
    rsync -avz -e "${SSH_CMD}" nginx.conf "${DEPLOY_TARGET}:/etc/nginx/" &&
        rsync -avz --delete -e "${SSH_CMD}" --rsync-path="mkdir -p ${STAGING_DIR} && rsync" \
            nginx server "${DEPLOY_TARGET}:${STAGING_DIR}/" &&
        rsync -avz --delete -e "${SSH_CMD}" --rsync-path="mkdir -p /var/www/door-sec && rsync" \
            dist/ "${DEPLOY_TARGET}:/var/www/door-sec/"
}

nginxSetup() {
    ${SSH_CMD} "${DEPLOY_TARGET}" \
        "bash ${STAGING_DIR}/server/install-site.sh ${STAGING_DIR} && nginx -t && systemctl reload nginx"
}

printf "Building... \n"
if ! pnpm build; then
    printf "Build failed! \n" >&2
    exit 1
fi

printf "Deploying to ${DEPLOY_TARGET}... \n"
if ! copy; then
    printf "File deployment failed! \n" >&2
    exit 1
fi

if ! nginxSetup; then
    printf "Nginx setup failed! \n" >&2
    exit 1
fi

# Report the site address; in GitHub Actions it becomes the deployment URL.
if ! fqdn="$(${SSH_CMD} "${DEPLOY_TARGET}" /usr/local/sbin/door-sec-renew-cert --print-fqdn)"; then
    printf "Could not read the site address! \n" >&2
    exit 1
fi
printf "Deployed to https://%s \n" "${fqdn}"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    printf "url=https://%s\n" "${fqdn}" >>"${GITHUB_OUTPUT}"
fi
