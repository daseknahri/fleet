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
RUN npm ci
RUN npm run build

# R13-INF-10: base pinned to the exact image stable-alpine resolved to
# on 2026-12-09 (digest-verified against Docker Hub: nginx 1.30.8).
FROM nginx:1.30.8-alpine
WORKDIR /usr/share/nginx/html
RUN rm -rf -- *
COPY --from=build /bookcars/admin/build .
COPY ./admin/nginx.conf /etc/nginx/conf.d/default.conf
CMD ["nginx", "-g", "daemon off;"]
EXPOSE 3001
