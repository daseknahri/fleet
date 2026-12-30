#!/bin/sh
# R15 (FE B5) - setup, then exec node as PID 1 so SIGTERM from
# Docker/Coolify reaches the server (the old sh -c wrapper swallowed
# signals and every stop was a SIGKILL after the grace period).
#
# R28 deploy hardening (R27 gap-hunt #10) - non-root backend without
# breaking existing volumes: the image still STARTS as root, but
# only to migrate volume ownership, then re-execs itself as the
# unprivileged node user (uid 1000) via su-exec; setup + server
# never run as root. The chown touches only files not already owned
# by node, so the first boot on a root-owned cdn/backend_logs volume
# migrates it and later boots just walk the tree. Files stay
# world-readable (default umask), so the frontend nginx worker keeps
# reading the shared cdn volume. If the container is started with an
# explicit non-root user, the root branch is skipped and setup runs
# directly (volumes must already be writable by that user).
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /var/www/cdn/bookcars /bookcars/backend/logs
  find /var/www/cdn/bookcars /bookcars/backend/logs ! -user node -exec chown node:node {} +
  exec su-exec node "$0" "$@"
fi
node dist/src/setup/setup.js
exec node --import ./dist/src/monitoring/instrument.js dist/src
