# Commercial P0 — subscription ledger, SMTP readiness, go-live gate

17 Dec 2026. Copy-per-client: each deployment carries one licence
state for its agency. Collection is manual (cash/transfer recorded
by the platform admin); there is no online collection and no card
checkout promise.

## Safety defaults (do not regress)

- `BC_SUBSCRIPTION_ENFORCEMENT=warn` by default: the app reports and
  warns (admin banner, `X-Subscription-Warning` header, in-app
  dunning notifications) but **never locks the pilot/agency out**.
  Only an explicit `enforce` value blocks new car/booking creation
  while paused/suspended/cancelled (HTTP 402). Reads, existing
  bookings, payments and exports are never blocked. `off` silences
  warnings. A typo reads as `warn`, never as `enforce`.
- Founding price **ruled for the start 19 Dec 2026**: 149 MAD/mo is
  OK at start, money collection later; setup waived for the first
  agencies (default `BC_SUBSCRIPTION_SETUP_MAD=0`, env can set a real
  setup fee later). `BC_SUBSCRIPTION_PRICE_RULED` defaults true; set
  it false to label the price proposed again. No payment activation
  follows from this ruling.
- Invoicing-entity and RIB env placeholders stay empty until the
  real entity exists. No ICE/RC/IF/RIB is ever invented; SaaS
  invoices issued before then carry `entityComplete=false` and are
  billing records, not fiscal documents.
- Legal texts (ToS, privacy Law 09-08, SaaS terms, fr/ar/en/es) are
  honest drafts marked "under legal review" until
  `BC_LEGAL_REVIEWED=true` after a real legal review.

## Env (backend)

| Var | Default | Meaning |
|---|---|---|
| `BC_SUBSCRIPTION_MONTHLY_MAD` | 149 | Monthly licence (ruled for start 19 Dec 2026) |
| `BC_SUBSCRIPTION_SETUP_MAD` | 0 | One-off setup (waived for first agencies) |
| `BC_SUBSCRIPTION_TRIAL_DAYS` | 30 | Trial length |
| `BC_SUBSCRIPTION_GRACE_DAYS` | 14 | Grace after due date |
| `BC_SUBSCRIPTION_ENFORCEMENT` | warn | warn / enforce / off |
| `BC_SUBSCRIPTION_PRICE_RULED` | true | Owner ruled the price (19 Dec 2026, for the start) |
| `BC_PLATFORM_ENTITY_*` | empty | NAME/ICE/RC/IF/PATENTE/ADDRESS/CITY |
| `BC_PLATFORM_ACCOUNT_HOLDER` / `BC_PLATFORM_BANK_NAME` / `BC_PLATFORM_RIB` | empty | Manual payment destination (API returns masked tail only) |
| `BC_SMTP_MODE` | inferred | `catcher` (mailpit capture) or `real` |
| `BC_LEGAL_REVIEWED` | false | Legal review done |
| `BC_BACKUP_LAST_AT` | empty | ISO time of last verified backup (stamped by `scripts/backup.mjs` after a verified restore drill; see `docs/backup-restore-runbook.md`) |
| `BC_BACKUP_STAMP_FILE` | empty | stamp file `/health` reads when `BC_BACKUP_LAST_AT` is empty |
| `BC_BACKUP_MAX_AGE_HOURS` | `36` | age after which backup state is `stale` |

## API

- `GET /api/commercial/pricing` — public founding offer (no RIB).
- `GET /api/commercial/status` — agency/admin: config, licence,
  invoices, payments, SMTP status, enforcement decision.
- `POST /api/commercial/subscription` — platform admin: create/update licence.
- `POST /api/commercial/subscription/transition` — admin:
  `pause|suspend|reactivate|start-trial|cancel`.
- `POST /api/commercial/invoices` — admin: issue SaaS invoice
  (setup included until paid; sequential `SUB-YYYY-000001`).
- `POST /api/commercial/payments` — admin: record cash/transfer
  (idempotency key; full payment extends the period and reactivates).
- `POST /api/commercial/dunning/run` — admin: in-app reminder to
  agency staff (idempotent per stage per day; never auto-suspends).
- `GET /api/commercial/smtp-status` — agency/admin, booleans only.
- `POST /api/commercial/smtp-test` — admin only, mails the admin's
  own address (never an arbitrary recipient).
- `GET /api/commercial/preflight` — agency/admin go-live gate:
  blocking vs warning checks (TEST cars/locations, seed supplier,
  WhatsApp, RIB, fiscal identity, insurance extras confirmation,
  SMTP catcher, placeholder contact email (.local/test blocks),
  payment providers, brand, entity, legal, price,
  subscription, backup).

## Admin / public surfaces

- Admin `/billing` — licence, invoices, cash ledger (admin writes).
- Admin `/go-live` — pre-flight gate + SMTP status + test mail.
- Admin `/help` — first-run checklist (per-device ticks).
- Admin banner — dunning warning on every page except Billing.
- Public `/for-agencies` (alias `/pricing`) — founding offer + CTA.
- Public `/saas-terms`, rewritten `/tos` + `/privacy` (fr/ar/en/es):
  real cancellation rule D2 (free ≥24h, inside 24h first day kept),
  pay-on-site/WhatsApp model, Law 09-08, Moroccan governing law.

## Operator sequence for a paying agency

1. Fill entity/RIB env (real values only), rule the price, set
   `BC_SUBSCRIPTION_PRICE_RULED=true`.
2. Admin → Billing → create licence (trial) with the agency supplier.
3. Issue first invoice (setup + month), collect cash/transfer,
   record the payment against the invoice.
4. Before real customers: Admin → Go-live shows zero blocking
   failures (or owner-signed exceptions recorded outside the app).
5. Keep enforcement `warn` until the owner explicitly rules
   `enforce` for that deployment.
