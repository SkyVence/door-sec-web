#!/usr/bin/env bash

readonly SERVER_TAILNET="${DEVICE:?Set the GitHub Actions variable DEVICE to the tailnet device name}"
readonly SERVER_USER="root"
readonly DEPLOY_TARGET="${SERVER_USER}@${SERVER_TAILNET}"
# Tailscale SSH authenticates both ends over the tailnet, so no key or pinned
# known_hosts is needed; just accept the host key on first connect.
readonly SSH_CMD="ssh -o StrictHostKeyChecking=accept-new"

copy() {
    rsync -avz -e "${SSH_CMD}" nginx.conf "${DEPLOY_TARGET}:/etc/nginx/" &&
        rsync -avz -e "${SSH_CMD}" dist/ "${DEPLOY_TARGET}:/var/www/"
}

nginxSetup() {
    ${SSH_CMD} "${DEPLOY_TARGET}" "nginx -t && systemctl reload nginx"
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
