# Outbound integrations (R36, gap-hunt #7 + #8)

## API keys (read-only first)

- Owner (Supplier account) only: `POST /api/integrations/api-keys`
  `{ name, scopes, expiresAt? }` — scopes are a non-empty subset of
  `cars:read`, `bookings:read`, `clients:read`. The plaintext key
  (`ga_live_...`) is returned **once**; only its SHA-256 hash and a
  lookup prefix are stored.
- `GET /api/integrations/api-keys` lists keys (prefix, scopes,
  lastUsedAt, revokedAt) — never the key.
- `POST /api/integrations/api-keys/:id/revoke` (or `DELETE .../:id`)
  revokes immediately; a revoked/expired/unknown key all answer 401.
- Summary reads, agency scope taken from the key itself:
  `GET /api/v1/cars`, `GET /api/v1/bookings?status=`,
  `GET /api/v1/clients` with `Authorization: Bearer ga_live_...`
  (or `X-API-Key`). `limit` (max 200) / `offset` paging, `total`
  included. Per-key rate limit 120/min (`RateLimit-*` headers).
- Rows are allowlist summaries: no purchase price/financing/
  insurance policy data, no RIB/bank details, no CIN/passport/
  licence fields, no document URLs. `dailyPrice`/`deposit` and
  booking `price` are included — the owner granted that scope.

## Outbound webhooks

- Owner only: `POST /api/integrations/webhook-endpoints`
  `{ url, events }`, `GET` list, `PATCH /:id` (url/events/active),
  `DELETE /:id`, `GET /api/integrations/webhook-deliveries`
  (delivery log, optional `?status=` / `?endpoint=`).
- Events: `booking.created`, `booking.confirmed`,
  `booking.cancelled`, `payment.recorded` (new Posted payments
  only). Payload: `{ id, type, createdAt, agencyId, data }` where
  `data` is the same summary shape as the API. `id` is stable per
  logical event for receiver dedupe.
- The signing secret (`whsec_...`) is shown **once**; only its
  SHA-256 hash is stored. Verify deliveries with:

  ```
  X-GA-Signature: t=<unix seconds>,v1=<hex>
  v1 = HMAC_SHA256(key = sha256hex(secret), msg = t + '.' + rawBody)
  ```

  Reject timestamps older than ~5 minutes.
- Delivery: immediate attempt, then retries after 1m/5m/30m/2h/6h
  (6 attempts total), then dead-lettered as `failed` in the log.
  Only 2xx counts as delivered; redirects are not followed.
- SSRF guard: HTTPS only, no embedded credentials, no
  localhost/*.local/*.internal, and every DNS answer must be a
  public IP — checked at create/update **and** before every
  delivery attempt. Known residual: DNS is checked, then the HTTP
  client resolves again (rebinding window); HTTPS certificate
  validation for the public hostname bounds it.

## Fleet registry heartbeat + support bundle (DARK)

- **Off by default, sends nothing.** `BC_FLEET_REGISTRY_ENABLED`
  must be exactly `true` and `BC_FLEET_REGISTRY_URL` set before a
  heartbeat can leave the copy. Phone-home consent is the owner's
  ruling and is still owed — no client copy enables this until it
  is ruled.
- Payload is an allowlist: copy slug (`BC_COPY_SLUG`), version,
  baked commit, health states, backup state/age, applied
  migration ids (R35 ledger names), and car/booking/user
  **counts**. No client PII, no config values, no host paths.
  Sent every 6h when enabled, `Authorization: Bearer
  BC_FLEET_REGISTRY_TOKEN` when set.
- Support bundle: `node scripts/support-bundle.mjs [--log <path>]
  [--lines 200] [--out <path>]` — version, config **names** with
  set/unset (never values), redacted log tail.
