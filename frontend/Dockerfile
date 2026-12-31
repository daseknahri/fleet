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
# Storefront brand identity (name/taglines/address/phone/WhatsApp/
# email/socials/logo/banner): build-time, per client, no source edit.
# Empty defaults are deliberate - vite.config.ts fails a production
# build that is missing required VITE_BC_BRAND_* values, so a copy
# for a new agency can never silently publish the previous client's
# identity. Current-client (ZHO) example: frontend/.env.example.
ARG VITE_BC_BRAND_NAME=
ARG VITE_BC_BRAND_TAGLINE_FR=
ARG VITE_BC_BRAND_TAGLINE_EN=
ARG VITE_BC_BRAND_DESCRIPTION_FR=
ARG VITE_BC_BRAND_TWITTER_DESCRIPTION_FR=
ARG VITE_BC_BRAND_ADDRESS=
ARG VITE_BC_BRAND_CITY=
ARG VITE_BC_BRAND_PHONE_DISPLAY=
ARG VITE_BC_BRAND_PHONE_HREF=
ARG VITE_BC_BRAND_WHATSAPP_HREF=
ARG VITE_BC_BRAND_EMAIL=
ARG VITE_BC_BRAND_MAPS_HREF=
ARG VITE_BC_BRAND_YOUTUBE_HREF=
ARG VITE_BC_BRAND_YOUTUBE_LABEL=
ARG VITE_BC_BRAND_FACEBOOK_HREF=
ARG VITE_BC_BRAND_SITE_URL=
ARG VITE_BC_BRAND_LOGO_SRC=
ARG VITE_BC_BRAND_BANNER_SRC=
ARG VITE_BC_BRAND_OG_IMAGE_SRC=
ARG VITE_BC_BRAND_EMPTY_FLEET_FR=
ARG VITE_BC_BRAND_EMPTY_FLEET_EN=
ARG VITE_BC_BRAND_EMPTY_FLEET_AR=
ARG VITE_BC_BRAND_EMPTY_FLEET_ES=
# R31: per-client indexing call for the generated robots.txt/
# sitemap.xml (seoCore.ts). Default indexable; false = disallow-all
# robots with no Sitemap line for a pre-launch copy.
ARG VITE_BC_ROBOTS_INDEXABLE=true
# R33 (gap-hunt #5/#6): browser error reporting DSN (empty = dark,
# no handlers/no network) and the storefront default language
# (fr; x-default hreflang target). Build-time, per client copy.
ARG VITE_BC_SENTRY_DSN_FRONTEND=
ARG VITE_BC_DEFAULT_LANGUAGE=fr
# R35 (gap-hunt #5b/#5c): base currency + agency timezone build
# args, provision-written from the same --currency/--timezone as
# backend BC_BASE_CURRENCY/BC_TIMEZONE (admin takes the same pair
# as VITE_BC_CURRENCY/VITE_BC_TIMEZONE). Defaults reproduce the
# current production build (MAD / Africa/Casablanca) exactly.
ARG VITE_BC_BASE_CURRENCY=MAD
ARG VITE_BC_TIMEZONE=Africa/Casablanca
# R33 (gap-hunt #3): analytics build args. Defaults reproduce
# current production (Histats counter on the gestionauto
# hostnames, GA off); a client copy overrides via compose/Coolify
# env from its provision pack (disabled until it supplies its own
# counter/id). Before R33 the GA vars were not forwarded at all,
# so GA could never turn on in a Docker build. The privacy/cookie
# disclosure is generated from these same values.
ARG VITE_BC_HISTATS_ENABLED=true
ARG VITE_BC_HISTATS_COUNTER_ID=5069485
ARG VITE_BC_HISTATS_HOSTNAMES=gestionauto.ibnbatoutaweb.com,www.gestionauto.ibnbatoutaweb.com
ARG VITE_BC_GOOGLE_ANALYTICS_ENABLED=false
ARG VITE_BC_GOOGLE_ANALYTICS_ID=
ENV VITE_BC_WEBSITE_NAME=$VITE_BC_WEBSITE_NAME
ENV VITE_BC_API_HOST=$VITE_BC_API_HOST
ENV VITE_BC_CONTACT_EMAIL=$VITE_BC_CONTACT_EMAIL
ENV VITE_BC_BRAND_NAME=$VITE_BC_BRAND_NAME
ENV VITE_BC_BRAND_TAGLINE_FR=$VITE_BC_BRAND_TAGLINE_FR
ENV VITE_BC_BRAND_TAGLINE_EN=$VITE_BC_BRAND_TAGLINE_EN
ENV VITE_BC_BRAND_DESCRIPTION_FR=$VITE_BC_BRAND_DESCRIPTION_FR
ENV VITE_BC_BRAND_TWITTER_DESCRIPTION_FR=$VITE_BC_BRAND_TWITTER_DESCRIPTION_FR
ENV VITE_BC_BRAND_ADDRESS=$VITE_BC_BRAND_ADDRESS
ENV VITE_BC_BRAND_CITY=$VITE_BC_BRAND_CITY
ENV VITE_BC_BRAND_PHONE_DISPLAY=$VITE_BC_BRAND_PHONE_DISPLAY
ENV VITE_BC_BRAND_PHONE_HREF=$VITE_BC_BRAND_PHONE_HREF
ENV VITE_BC_BRAND_WHATSAPP_HREF=$VITE_BC_BRAND_WHATSAPP_HREF
ENV VITE_BC_BRAND_EMAIL=$VITE_BC_BRAND_EMAIL
ENV VITE_BC_BRAND_MAPS_HREF=$VITE_BC_BRAND_MAPS_HREF
ENV VITE_BC_BRAND_YOUTUBE_HREF=$VITE_BC_BRAND_YOUTUBE_HREF
ENV VITE_BC_BRAND_YOUTUBE_LABEL=$VITE_BC_BRAND_YOUTUBE_LABEL
ENV VITE_BC_BRAND_FACEBOOK_HREF=$VITE_BC_BRAND_FACEBOOK_HREF
ENV VITE_BC_BRAND_SITE_URL=$VITE_BC_BRAND_SITE_URL
ENV VITE_BC_BRAND_LOGO_SRC=$VITE_BC_BRAND_LOGO_SRC
ENV VITE_BC_BRAND_BANNER_SRC=$VITE_BC_BRAND_BANNER_SRC
ENV VITE_BC_BRAND_OG_IMAGE_SRC=$VITE_BC_BRAND_OG_IMAGE_SRC
ENV VITE_BC_BRAND_EMPTY_FLEET_FR=$VITE_BC_BRAND_EMPTY_FLEET_FR
ENV VITE_BC_BRAND_EMPTY_FLEET_EN=$VITE_BC_BRAND_EMPTY_FLEET_EN
ENV VITE_BC_BRAND_EMPTY_FLEET_AR=$VITE_BC_BRAND_EMPTY_FLEET_AR
ENV VITE_BC_BRAND_EMPTY_FLEET_ES=$VITE_BC_BRAND_EMPTY_FLEET_ES
ENV VITE_BC_ROBOTS_INDEXABLE=$VITE_BC_ROBOTS_INDEXABLE
ENV VITE_BC_SENTRY_DSN_FRONTEND=$VITE_BC_SENTRY_DSN_FRONTEND
ENV VITE_BC_DEFAULT_LANGUAGE=$VITE_BC_DEFAULT_LANGUAGE
ENV VITE_BC_BASE_CURRENCY=$VITE_BC_BASE_CURRENCY
ENV VITE_BC_TIMEZONE=$VITE_BC_TIMEZONE
ENV VITE_BC_HISTATS_ENABLED=$VITE_BC_HISTATS_ENABLED
ENV VITE_BC_HISTATS_COUNTER_ID=$VITE_BC_HISTATS_COUNTER_ID
ENV VITE_BC_HISTATS_HOSTNAMES=$VITE_BC_HISTATS_HOSTNAMES
ENV VITE_BC_GOOGLE_ANALYTICS_ENABLED=$VITE_BC_GOOGLE_ANALYTICS_ENABLED
ENV VITE_BC_GOOGLE_ANALYTICS_ID=$VITE_BC_GOOGLE_ANALYTICS_ID
RUN npm run build
# R29: bake the commit stamp next to the SPA shell. Only a
# hex SHA is emitted; anything else (empty, TODO placeholder,
# free text) becomes "unknown" - never an operator claim,
# and no shell/JSON injection through the build arg.
RUN case "$GIT_COMMIT" in ""|*[!0-9a-fA-F]*) commit=unknown ;; *) commit="$GIT_COMMIT" ;; esac; \
    printf '{"commit":"%s","component":"frontend"}\n' "$commit" > build/version.json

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
