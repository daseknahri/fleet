#!/usr/bin/env bash
# R13-INF-11 - CI guard: the git-tracked .env.docker files are baked into
# the images (backend/frontend/admin Dockerfiles all COPY ./.env.docker
# .env), so they must hold placeholders only. Fails (exit 1) if a
# secret-bearing key carries a real (non-placeholder) value.
#
# What counts as secret-bearing: a key naming a secret, password, token,
# private key, DSN, API key or client/app secret. Values that pass: empty,
# a placeholder marker (REPLACE_IN_COOLIFY_ENV, PLACEHOLDER_IN_COOLIFY,
# CHANGE_ME, ...), a plain number (durations such as BC_TOKEN_EXPIRE_AT),
# or a filesystem path (BC_PRIVATE_KEY=/etc/ssl/...). The password inside
# BC_DB_URI is checked the same way. Non-secret config values (hosts,
# URLs, brand name, feature flags) are out of scope: INF-01 owns the
# mailpit removal, and those values are public config, not credentials.
# Usage: bash scripts/check-env-docker-placeholders.sh [file ...]
# Defaults to the three .env.docker files. Prints only offending key
# names, never values.
set -euo pipefail

cd "$(dirname "$0")/.."

SECRET_KEY_RE='(SECRET|PASS(WORD)?|TOKEN|PRIVATE|DSN|API_KEY|CLIENT_SECRET|APP_SECRET)'
PLACEHOLDER_RE='^(REPLACE_IN_COOLIFY_ENV|PLACEHOLDER_IN_COOLIFY|CHANGE_ME|CHANGEME|YOUR_[A-Z0-9_]+|TODO|EXAMPLE|DUMMY|X+|TEST|TESTING)$'
NON_SECRET_VALUE_RE='^([0-9]+|/[^[:space:]]*|[A-Za-z]:\\[^[:space:]]*)$'

files=("$@")
if [ "${#files[@]}" -eq 0 ]; then
  files=(backend/.env.docker frontend/.env.docker admin/.env.docker)
fi

fail=0
for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "missing file: $f" >&2; fail=1; continue; }
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      ''|'#'*) continue ;;
    esac
    key="$(printf '%s' "$key" | tr -d '[:space:]')"
    value="$(printf '%s' "${value:-}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    if printf '%s' "$key" | grep -Eiq "$SECRET_KEY_RE"; then
      if [ -z "$value" ]; then
        continue
      fi
      if printf '%s' "$value" | grep -Eiq "$PLACEHOLDER_RE"; then
        continue
      fi
      if printf '%s' "$value" | grep -Eq "$NON_SECRET_VALUE_RE"; then
        continue
      fi
      echo "$f: $key holds a non-placeholder value" >&2
      fail=1
    fi
    if [ "$key" = 'BC_DB_URI' ]; then
      pw="$(printf '%s' "$value" | sed -n 's|.*://[^:]*:\([^@]*\)@.*|\1|p')"
      if [ -n "$pw" ] && ! printf '%s' "$pw" | grep -Eiq "$PLACEHOLDER_RE"; then
        echo "$f: BC_DB_URI holds a non-placeholder password" >&2
        fail=1
      fi
    fi
  done < "$f"
done

if [ "$fail" -ne 0 ]; then
  echo "check-env-docker-placeholders: FAILED - replace the values above with placeholders (or move them to Coolify env)" >&2
  exit 1
fi
echo "check-env-docker-placeholders: OK (${files[*]})"
