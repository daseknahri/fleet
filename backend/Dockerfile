# syntax=docker/dockerfile:1

# R32 (gap-hunt #5): two-stage build. The build stage compiles and
# prunes; the runtime stage carries only dist + production
# node_modules + the baked .env/.build-commit + entrypoint +
# setup seed images + migrations. No TypeScript source, no test
# suite (dist/__tests__ and dist/scripts are removed before the
# copy), no devDependencies in the shipped image.
#
# R13-INF-10: base pinned to the exact image lts-alpine resolved to on
# 2026-12-09 (digest-verified against Docker Hub: node 26.15.0), so
# rebuilds are reproducible instead of silently tracking the LTS line.
FROM node:26.15.0-alpine AS build
WORKDIR /bookcars/backend
COPY ./backend ./
COPY ./backend/.env.docker .env
COPY ./packages /bookcars/packages
# R13-INF-10: npm ci (exact lockfile reproduction) instead of npm install.
# The lockfile was re-synced for this: easy-currencies 1.10.2 was
# declared in package.json but missing from the lock, so npm ci
# refused until the lock was regenerated (--package-lock-only).
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=10000
# R32: tests never compile into the image. tsc over __tests__ also
# broke the image build at base 1b668ee0: suites import
# ../../scripts/*.mjs (not copied into this stage) and
# mongodb-memory-server (not a backend dependency), so
# `npm run build` failed in Docker while passing in a worktree.
# Jest runs from the worktree lane (dist/__tests__/globalSetup.js
# is built there), never from this image.
RUN rm -rf __tests__
# Build at image build time: devDependencies are only guaranteed here,
# and NODE_ENV=production at runtime would make the packages' `npm i` skip them.
RUN npm run build
# R32: strip everything the runtime must not carry, then prune
# devDependencies (backend + the three runtime packages, whose
# production deps are @babel/runtime / easy-currencies). Compiled
# tests and dev/seed scripts never reach the runtime stage.
RUN rm -rf dist/__tests__ dist/scripts dist/tsconfig.tsbuildinfo \
 && find dist \( -name '*.d.ts' -o -name '*.d.ts.map' \) -delete \
 && npm prune --omit=dev \
 && for p in bookcars-types bookcars-helper currency-converter; do \
      (cd "/bookcars/packages/$p" && npm prune --omit=dev); \
    done

FROM node:26.15.0-alpine AS runtime
# R29 (gap-hunt #2): bake-only deploy commit stamp. GIT_COMMIT is a
# build arg (compose forwards it from Coolify env at BUILD time);
# it is written to .build-commit, the only source /health reads.
# There is deliberately no ENV stamp: a runtime env edit + restart
# of an old image must not restamp it. Empty/TODO builds stamp
# nothing and /health reports 'unknown', which deploy-verify
# --deploy fails.
ARG GIT_COMMIT=
WORKDIR /bookcars/backend
# R28 deploy hardening (R27 gap-hunt #10): su-exec lets the
# entrypoint chown the (possibly root-owned) cdn/backend_logs
# volumes as root, then drop to the unprivileged node user for
# setup + server. No USER directive: a plain USER node would break
# writes on existing root-owned volumes (the original deferral).
RUN apk add --no-cache su-exec
COPY --from=build /bookcars/backend/dist ./dist
COPY --from=build /bookcars/backend/node_modules ./node_modules
COPY ./backend/package.json ./package.json
COPY ./backend/.env.docker .env
COPY ./backend/docker-entrypoint.sh ./docker-entrypoint.sh
# Setup seed images (setup.ts reads scripts/img) and the ops
# migrations are the only non-dist files the runtime keeps.
COPY ./backend/scripts/img ./scripts/img
COPY ./backend/migrations ./migrations
# Runtime packages: compiled index.js + package.json (type: module)
# + production node_modules only - no .ts source, no dev tooling.
# bookcars-types has no runtime dependencies, so no node_modules.
COPY --from=build /bookcars/packages/bookcars-types/index.js /bookcars/packages/bookcars-types/index.js
COPY --from=build /bookcars/packages/bookcars-types/package.json /bookcars/packages/bookcars-types/package.json
COPY --from=build /bookcars/packages/bookcars-helper/index.js /bookcars/packages/bookcars-helper/index.js
COPY --from=build /bookcars/packages/bookcars-helper/package.json /bookcars/packages/bookcars-helper/package.json
COPY --from=build /bookcars/packages/bookcars-helper/node_modules /bookcars/packages/bookcars-helper/node_modules
COPY --from=build /bookcars/packages/currency-converter/index.js /bookcars/packages/currency-converter/index.js
COPY --from=build /bookcars/packages/currency-converter/package.json /bookcars/packages/currency-converter/package.json
COPY --from=build /bookcars/packages/currency-converter/node_modules /bookcars/packages/currency-converter/node_modules
RUN printf '%s' "$GIT_COMMIT" > ./.build-commit \
 && chmod +x ./docker-entrypoint.sh \
 && mkdir -p logs
# R15 (FE B5): exec-form entrypoint - setup, then exec node as PID 1
# (signals reach the server). Privilege drop in docker-entrypoint.sh
# (root chown, su-exec node); existing cdn / backend_logs volumes
# are root-owned; see docker-entrypoint.sh.
ENTRYPOINT ["./docker-entrypoint.sh"]
EXPOSE 4002
