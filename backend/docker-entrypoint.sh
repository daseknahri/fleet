#!/bin/sh
# R15 (FE B5) — setup, then exec node as PID 1 so SIGTERM from
# Docker/Coolify reaches the server (the old sh -c wrapper swallowed
# signals and every stop was a SIGKILL after the grace period).
# USER node is deliberately NOT set: the cdn and backend_logs
# volumes are root-owned in existing deployments, so dropping
# privileges here would break writes until volume ownership is
# migrated.
set -e
node dist/src/setup/setup.js
exec node --import ./dist/src/monitoring/instrument.js dist/src
