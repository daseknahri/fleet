# Copy-per-client provisioning (client #2, same-day)

Decision (14 Dec 2026): one codebase, a scripted separate deployment
+ database per client now; true multi-tenancy only at 10+ clients or
when ops exceed ~1 day/month. R30 made the stack provisionable:
hosts, brand and document prefix are env-driven with production
defaults, so a new client is a new Coolify application + env set —
never a source edit.

## Generate the pack

```bash
node scripts/provision-client.mjs \
  --slug agency2 --brand "Agency Two" \
  --domain agency2.example.com \
  --admin-email owner@agency2.example.com \
  --prefix A2
```

Writes `provision-agency2/coolify-env.txt` (every env var the stack
consumes - parity with `docker-compose.prod.yml` + the frontend
Dockerfile is pinned by test - a fresh mongo password, and TODO
placeholders only for brand identity / deploy commit) and
`checklist.md` (DNS → SMTP decision → Coolify + first deploy → seed →
backup/drill → money-path smoke → go-live pre-flight, with this
client's values filled in). The script refuses to overwrite an
existing folder, rejects unknown/duplicate flags and line-break
(env-injection) values, and never prints secrets.

Mail authentication DNS (R35) is checklist step 1, with the SMTP
decision in step 2: publish SPF (`v=spf1 include:<provider> -all`,
one record only), DKIM (`<selector>._domainkey` TXT from the
provider console) and DMARC (`_dmarc` TXT, start `p=none` with a
read `rua=` mailbox, tighten after reports) for the sending
domain, or reset/activation mail from a fresh client domain lands
in spam. `deploy-verify --mail-domain <domain> --dkim-selector
<selector>` asserts the three records (WARN while missing or
monitor-only; `--require-mail-dns` fails the gate once mail is
promised).

Schema migrations (R35) run through the ledger runner, never by
hand-editing a copy: `node backend/migrations/run.mjs` (dry-run
default) then `--apply --confirm <db>` records each migration in
the `SchemaMigration` collection (name/hash/appliedAt), in order,
idempotently; a hash mismatch refuses. The two 2026-12-04 one-off
scripts are baseline entries (recorded, not re-executed). Run
dry-run + apply after first deploy and on every update batch that
ships a migration, on every client copy
(`backend/migrations/README.md`).

Mail ships bootable as written: empty `BC_SMTP_*` +
`BC_SMTP_MODE=catcher` + `MAIL_CATCHER_ACK=true` engages compose's
internal mailpit fallback, so production boots with
`/health` `mail.state=catcher` (reset/activation mail delivered to
nobody). Real SMTP is checklist step 2, BEFORE the first deploy:
fill every `BC_SMTP_*`, set `BC_SMTP_MODE=real`, delete the
`MAIL_CATCHER_ACK` line (never set it to `false`).

## What varies per client (all env, no code)

| Concern | Env |
|---|---|
| Brand (titles, PDFs, emails) | `BC_WEBSITE_NAME` + `VITE_BC_WEBSITE_NAME` (build arg) |
| Storefront identity (name, taglines, address, phone/WhatsApp, email, socials, logo, banner) | `VITE_BC_BRAND_*` (build args, written by the provision script; production build fails loud while a required one is missing/TODO) |
| Document numbers | `BC_DOCUMENT_PREFIX` (new documents only) |
| Hosts | `BC_API_HOST`, `BC_ADMIN_HOST`, `BC_FRONTEND_HOST`, `VITE_BC_API_HOST` (build arg) |
| Cookie scope | `BC_AUTH_COOKIE_DOMAIN` - registrable domain derived public-suffix-aware (`agency.example.co.ma` → `example.co.ma`, never `co.ma`); override with `--cookie-domain` |
| Secrets | `SERVICE_PASSWORD_MONGO` + `SERVICE_PASSWORD_REDIS` generated per client in the pack (Redis requires auth in prod compose, R28); JWT/cookie come from Coolify magic vars `SERVICE_BASE64_64_JWT` / `SERVICE_BASE64_64_COOKIE` wired in compose - never set `BC_JWT_SECRET`/`BC_COOKIE_SECRET` in Coolify env (compose ignores them, rotating them rotates nothing) |
| Admin / contact inbox | `BC_ADMIN_EMAIL` (required, forwarded by compose), `BC_CONTACT_EMAIL` + `VITE_BC_CONTACT_EMAIL` (`--email`, defaulting to the admin inbox) |
| Subscription / entity / legal | `BC_SUBSCRIPTION_*` (founding 149/0/ruled), `BC_PLATFORM_ENTITY_*`, `BC_PLATFORM_RIB`, `BC_LEGAL_REVIEWED` - all forwarded by compose, empty entity = non-fiscal invoices |
| Locale defaults | `--currency` (default `MAD`) writes `BC_BASE_CURRENCY` + `VITE_BC_CURRENCY` (admin) + `VITE_BC_BASE_CURRENCY` (storefront) from one value; `--timezone` (default `Africa/Casablanca`) writes `BC_TIMEZONE` + `VITE_BC_TIMEZONE` (both SPAs) from one value (R35). Changing either after first deploy needs a rebuild (VITE_* are build-time); deploy-verify fails on a mismatched pair/trio. Plus `BC_DEFAULT_LANGUAGE`, `BC_WHATSAPP_CLAIM_EXPIRY_DAYS` |
| Backup truth | `BC_BACKUP_STAMP_FILE` (drill-verified stamp on the backend_logs volume) + `BC_BACKUP_LAST_AT` / `BC_BACKUP_MAX_AGE_HOURS` |
| Error reporting | `VITE_BC_SENTRY_DSN_FRONTEND` + `VITE_BC_SENTRY_DSN_ADMIN` (build args, R33) ship empty = dark (no handlers, no network); fill only with this client's own Sentry DSNs and rebuild |
| Language routes | `/fr` `/en` `/ar` `/es` prefixed public routes + hreflang sitemap/shell (R33); `VITE_BC_DEFAULT_LANGUAGE=fr` is the x-default target; unprefixed links keep working |
| Rollback retention | `GA_IMAGE_PREFIX=ga-<slug>` + `GA_IMAGE_TAG` = deploy head (= `GIT_COMMIT`) tags backend/admin/frontend images per head; previous head retained for `scripts/rollback.mjs` (`docs/rollback-runbook.md`) |
| Analytics (Histats / Google Analytics) | `VITE_BC_HISTATS_ENABLED` + `VITE_BC_HISTATS_COUNTER_ID` + `VITE_BC_HISTATS_HOSTNAMES`, `VITE_BC_GOOGLE_ANALYTICS_ENABLED` + `VITE_BC_GOOGLE_ANALYTICS_ID` (build args, R33). The provision pack ships both DISABLED; enable only with this agency's OWN counter/property. Privacy + cookie disclosure is generated from the same env, so it always names exactly what loads. Compose/Dockerfile defaults reproduce the current production counter for the existing stack only |
| Deploy pin | `GIT_COMMIT` (build arg only, R29 bake-only stamp in backend `.build-commit` + admin/frontend `/version.json`) = ga-deploy head, set before building, CI green first; no runtime commit env - editing env + restarting an old image restamps nothing |

## Rules that do not change per client

- Deploy only from `ga-deploy`, only after hosted CI is green on
  that commit and the host gate is green-green; one redeploy, then
  verify `/health` and admin/frontend `/version.json` report the baked commit.
  The gate is in the repo: `node scripts/deploy-verify.mjs
  --base-url https://api.<domain> --deploy --expect-commit <head>
  --admin-url https://admin.<domain> --frontend-url https://<domain>
  --env-file <coolify-env.txt> --backup-env-file <backup-job env>`
  (health mail/backup/disk/indexes/baked commit + admin/frontend
  `/version.json` baked commits + env brand23/price/
  BC_SMTP-or-ack/backup stamp/`GIT_COMMIT` + backup-job
  `BC_BACKUP_CDN_DIR`; a missing/stale admin or frontend stamp
  fails - a partial build is not a deploy);
  exit 0 required before calling the deploy done.
- No TEST data, no seed supplier name, on a paying client's stack.
  A new agency is created hidden (`publiclyListed=false` by default;
  legacy rows without the flag stay listed) and each new car starts
  unlisted. Publish from the admin supplier form ("Published on the
  public website") only when setup + go-live checklist pass; the
  same toggle hides it again. Cars publish per car ("Listed in
  search results").
- Storefront identity is never a code default: the current client
  (ZHO) values exist only as the explicit example in
  `frontend/.env.example` / `frontend/.env.docker.example`. Before
  the next production deploy of ANY stack, set its full
  `VITE_BC_BRAND_*` set in Coolify env or the frontend build fails
  (by design - the previous identity must never leak onto a copy).
- Brand asset files are build-gated (R31): the first client's
  `/zho-*` files live in `frontend/brand-assets/zho/` and are
  emitted only for that client's build; a new agency defaults to
  the neutral `/brand-logo.svg` + `/brand-banner.svg` placeholders
  (replace before go-live) and the build fails on a local asset
  path with no shipped file. `robots.txt`/`sitemap.xml` are
  generated from the brand site URL (public pages only,
  auth/checkout disallowed); `VITE_BC_ROBOTS_INDEXABLE=false`
  holds a pre-launch copy out of Google. Deploy-verify asserts
  the robots/sitemap surface and that `/zho-*` 404s on a non-ZHO
  storefront.
- Daily backup + off-host copy + restore drill per stack, Coolify
  env included in the backup. Before go-live also run the REAL
  restore drill (`scripts/restore-drill.mjs`, R30): restore.mjs
  execute into a throwaway Mongo (same db name, never the live URI)
  + temp CDN dir, confirm token naming backup+target, snapshot
  inspected, throwaway deleted by hand. Env placeholders fail
  early: `deploy-verify.mjs --env-only` value-shape preflight
  (TODO GIT_COMMIT/brand/backup paths) runs before building.
- Cash / wire / WhatsApp-confirm first; Stripe/PayPal stay disabled
  until real credentials exist.
- Updates: batched releases from the same `ga-deploy` head to every
  client stack, oldest client last after the pilot soaks.

## Rename note

The platform brand itself is still "Gestion Auto" by default
(competitor collision known; final name is the user's pick). The
rename is now one env change per stack (`BC_WEBSITE_NAME`,
`VITE_BC_WEBSITE_NAME`, `BC_DOCUMENT_PREFIX`, domains) plus a
redeploy — no code pass. Already-issued invoices/references keep
their original prefix forever.
