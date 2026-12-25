# syntax=docker/dockerfile:1

# R13-INF-10: base pinned to the exact image lts-alpine resolved to on
# 2026-12-09 (digest-verified against Docker Hub: node 26.15.0).
FROM node:26.15.0-alpine AS build
WORKDIR /bookcars/frontend
COPY ./frontend ./
COPY ./frontend/.env.docker .env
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
ARG VITE_BC_WEBSITE_NAME=Gestion Auto
ARG VITE_BC_API_HOST=https://api.gestionauto.ibnbatoutaweb.com
# Contact email is build-time too (legal pages, pricing CTA, contact
# forms). Empty default = no placeholder contact is baked in; set a
# real address in Coolify (VITE_BC_CONTACT_EMAIL + BC_CONTACT_EMAIL)
# before redeploy. Go-live pre-flight blocks on a missing/.local one.
ARG VITE_BC_CONTACT_EMAIL=
ENV VITE_BC_WEBSITE_NAME=$VITE_BC_WEBSITE_NAME
ENV VITE_BC_API_HOST=$VITE_BC_API_HOST
ENV VITE_BC_CONTACT_EMAIL=$VITE_BC_CONTACT_EMAIL
RUN npm run build

# R13-INF-10: base pinned to the exact image stable-alpine resolved to
# on 2026-12-09 (digest-verified against Docker Hub: nginx 1.30.8).
FROM nginx:1.30.8-alpine
WORKDIR /usr/share/nginx/html
RUN rm -rf -- *
COPY --from=build /bookcars/frontend/build .
COPY ./frontend/nginx.conf /etc/nginx/conf.d/default.conf
CMD ["nginx", "-g", "daemon off;"]
EXPOSE 80
EXPOSE 443
