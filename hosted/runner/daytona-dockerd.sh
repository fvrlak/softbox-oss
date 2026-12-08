#!/bin/sh
set -eu
# Daytona persists /run across sandbox stop/start. Reused PIDs can make Docker
# mistake a stale containerd PID for a live process. Keep execution state unique
# to this boot; /var/lib/docker (images/containers) and app storage stay intact.
if docker --host=unix:///var/run/docker.sock info >/dev/null 2>&1; then
  echo 'Docker is already running' >&2
  exit 1
fi
runtime_dir=$(mktemp -d /run/softbox-docker.XXXXXX)
exec /usr/local/bin/softbox-dockerd-binary --host=unix:///var/run/docker.sock \
  --exec-root="$runtime_dir" --pidfile="$runtime_dir/docker.pid"
