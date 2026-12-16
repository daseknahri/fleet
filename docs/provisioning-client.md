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

Writes `provision-agency2/coolify-env.txt` (every env var, fresh
JWT/cookie/mongo secrets, TODO placeholders for SMTP/Stripe values
only the user can supply) and `checklist.md` (DNS → Coolify → seed →
backup/drill → money-path smoke → go-live pre-flight, with this
client's values filled in). The script refuses to overwrite an
existing folder and never prints secrets.

## What varies per client (all env, no code)

| Concern | Env |
|---|---|
| Brand (titles, PDFs, emails) | `BC_WEBSITE_NAME` + `VITE_BC_WEBSITE_NAME` (build arg) |
| Document numbers | `BC_DOCUMENT_PREFIX` (new documents only) |
| Hosts | `BC_API_HOST`, `BC_ADMIN_HOST`, `BC_FRONTEND_HOST`, `VITE_BC_API_HOST` (build arg) |
| Cookie scope | `BC_AUTH_COOKIE_DOMAIN` |
| Secrets | `BC_JWT_SECRET`, `BC_COOKIE_SECRET`, `SERVICE_PASSWORD_MONGO` (generated per client) |
| Deploy pin | `GIT_COMMIT` + `BC_GIT_COMMIT` = ga-deploy head, CI green first |

## Rules that do not change per client

- Deploy only from `ga-deploy`, only after hosted CI is green on
  that commit and the host gate is green-green; one redeploy, then
  verify `/health` reports the commit.
- No TEST data, no seed supplier name, on a paying client's stack.
  The storefront stays unlisted (`publiclyListed` unset/false)
  until the agency is ready to be public.
- Daily backup + off-host copy + restore drill per stack, Coolify
  env included in the backup.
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
