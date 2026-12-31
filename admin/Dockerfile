# syntax=docker/dockerfile:1

# R13-INF-10: base pinned to the exact image lts-alpine resolved to on
# 2026-12-09 (digest-verified against Docker Hub: node 26.15.0).
FROM node:26.15.0-alpine AS build
WORKDIR /bookcars/admin
COPY ./admin ./
COPY ./admin/.env.docker .env
COPY ./packages /bookcars/packages
# R13-INF-10: npm ci (exact lockfile reproduction) instead of
# npm install --force; npm ci --dry-run passes on this lockfile.
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=10000 \
 && node -e "require('lightningcss')" \
 || { echo 'FATAL: lightningcss native package missing after npm ci (optional-dep skip on network flake) - redeploy'; exit 1; }
# R30 rename/provisioning: brand + API host are build-time values for
# the SPA. Defaults reproduce today's production build exactly; a
# copy-per-client deployment overrides them via compose build args
# (Coolify env), no source edit. Shell env wins over the copied
# .env.docker in Vite's loadEnv.
# R29 (gap-hunt #2): deploy commit build arg, baked into
# build/version.json after the SPA build (see below) so
# deploy-verify can prove THIS image was rebuilt, not just
# the backend. Empty/TODO stamps "unknown" and fails verify.
ARG GIT_COMMIT=
ARG VITE_BC_WEBSITE_NAME=Gestion Auto
ARG VITE_BC_API_HOST=https://api.gestionauto.ibnbatoutaweb.com
# Contact email is build-time too (legal pages, pricing CTA, contact
# forms). Empty default = no placeholder contact is baked in; set a
# real address in Coolify (VITE_BC_CONTACT_EMAIL + BC_CONTACT_EMAIL)
# before redeploy. Go-live pre-flight blocks on a missing/.local one.
ARG VITE_BC_CONTACT_EMAIL=
# R33 (gap-hunt #5): browser error reporting DSN (empty = dark,
# no handlers/no network) + admin default language. Build-time.
ARG VITE_BC_SENTRY_DSN_ADMIN=
ARG VITE_BC_DEFAULT_LANGUAGE=fr
# R35 (gap-hunt #5b/#5c): base currency + agency timezone build
# args. Provision writes them from the same --currency/--timezone
# as backend BC_BASE_CURRENCY/BC_TIMEZONE; defaults reproduce the
# current production build (MAD / Africa/Casablanca) exactly.
ARG VITE_BC_CURRENCY=MAD
ARG VITE_BC_TIMEZONE=Africa/Casablanca
ENV VITE_BC_WEBSITE_NAME=$VITE_BC_WEBSITE_NAME
ENV VITE_BC_API_HOST=$VITE_BC_API_HOST
ENV VITE_BC_CONTACT_EMAIL=$VITE_BC_CONTACT_EMAIL
ENV VITE_BC_SENTRY_DSN_ADMIN=$VITE_BC_SENTRY_DSN_ADMIN
ENV VITE_BC_DEFAULT_LANGUAGE=$VITE_BC_DEFAULT_LANGUAGE
ENV VITE_BC_CURRENCY=$VITE_BC_CURRENCY
ENV VITE_BC_TIMEZONE=$VITE_BC_TIMEZONE
RUN npm run build
# R29: bake the commit stamp next to the SPA shell. Only a
# hex SHA is emitted; anything else (empty, TODO placeholder,
# free text) becomes "unknown" - never an operator claim,
# and no shell/JSON injection through the build arg.
RUN case "$GIT_COMMIT" in ""|*[!0-9a-fA-F]*) commit=unknown ;; *) commit="$GIT_COMMIT" ;; esac; \
    printf '{"commit":"%s","component":"admin"}\n' "$commit" > build/version.json

# R13-INF-10: base pinned to the exact image stable-alpine resolved to
# on 2026-12-09 (digest-verified against Docker Hub: nginx 1.30.8).
FROM nginx:1.30.8-alpine
WORKDIR /usr/share/nginx/html
RUN rm -rf -- *
COPY --from=build /bookcars/admin/build .
COPY ./admin/nginx.conf /etc/nginx/conf.d/default.conf
CMD ["nginx", "-g", "daemon off;"]
EXPOSE 3001
