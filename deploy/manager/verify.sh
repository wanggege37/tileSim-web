#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $1 =~ ^[0-9a-f]{40}$ ]]
release="$PWD/artifacts/$1"
exec bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL \
 --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
 --proc /proc --dev /dev --tmpfs /tmp --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
 --ro-bind "$release" "/release/$1" --ro-bind "$PWD/../current" /web --ro-bind "$PWD/app/smoke.py" /smoke.py \
 --ro-bind "$PWD/../venv" /venv --chdir /tmp --clearenv --setenv HOME /tmp --setenv PATH /usr/bin:/bin \
 --setenv LANG C.UTF-8 --setenv TILESIM_WEB_STATE_ROOT /tmp/state --setenv TILESIM_ROOT "/release/$1/backend" \
 --setenv TILESIM_CLI "/release/$1/TileSimCLI" --setenv TILESIM_DEPLOYMENT_MANIFEST "/release/$1/verified-backend.json" \
 /venv/bin/python -Bu /smoke.py
