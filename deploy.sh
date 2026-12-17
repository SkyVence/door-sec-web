#!/usr/bin/env bash

readonly SERVER_TAILNET="${DEVICE:?Set the GitHub Actions variable DEVICE to the tailnet device name}"
readonly SERVER_USER="root"
readonly DEPLOY_TARGET="${SERVER_USER}@${SERVER_TAILNET}"

copy() {
    rsync -avz nginx.conf "${DEPLOY_TARGET}:/etc/nginx/" &&
        rsync -avz dist/ "${DEPLOY_TARGET}:/var/www/"
}

nginxSetup() {
    ssh "${DEPLOY_TARGET}" "nginx -t && systemctl reload nginx"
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
