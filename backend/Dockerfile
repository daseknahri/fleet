# syntax=docker/dockerfile:1

# R13-INF-10: base pinned to the exact image lts-alpine resolved to on
# 2026-12-09 (digest-verified against Docker Hub: node 26.15.0), so
# rebuilds are reproducible instead of silently tracking the LTS line.
FROM node:26.15.0-alpine
# R29 (gap-hunt #2): bake-only deploy commit stamp. GIT_COMMIT is a
# build arg (compose forwards it from Coolify env at BUILD time);
# after COPY it is written to .build-commit, the only source
# /health reads. There is deliberately no ENV stamp: a runtime env
# edit + restart of an old image must not restamp it. Empty/TODO
# builds stamp nothing and /health reports 'unknown', which
# deploy-verify --deploy fails.
ARG GIT_COMMIT=
WORKDIR /bookcars/backend
COPY ./backend ./
COPY ./backend/.env.docker .env
COPY ./packages /bookcars/packages
RUN printf '%s' "$GIT_COMMIT" > ./.build-commit
# R13-INF-10: npm ci (exact lockfile reproduction) instead of npm install.
# The lockfile was re-synced for this: easy-currencies 1.10.2 was
# declared in package.json but missing from the lock, so npm ci
# refused until the lock was regenerated (--package-lock-only).
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=10000
# Build at image build time: devDependencies are only guaranteed here,
# and NODE_ENV=production at runtime would make the packages' `npm i` skip them.
RUN npm run build

# R28 deploy hardening (R27 gap-hunt #10): su-exec lets the
# entrypoint chown the (possibly root-owned) cdn/backend_logs
# volumes as root, then drop to the unprivileged node user for
# setup + server. No USER directive: a plain USER node would break
# writes on existing root-owned volumes (the original deferral).
RUN apk add --no-cache su-exec

# R15 (FE B5): exec-form entrypoint â€” setup, then exec node as PID 1
# (signals reach the server). Privilege drop in docker-entrypoint.sh (root chown, su-exec node);
# existing cdn /
# backend_logs volumes are root-owned; see docker-entrypoint.sh.
RUN chmod +x ./docker-entrypoint.sh
ENTRYPOINT ["./docker-entrypoint.sh"]
EXPOSE 4002
