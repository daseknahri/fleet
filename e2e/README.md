# Gestion Auto E2E (Playwright)

Headless end-to-end suite for GA. Drives the real frontend + admin + API
against a **local** build backed by a single-node in-memory MongoDB replica
set. Nothing here touches production: no Coolify, no live DB, no live
bookings/payments/approvals.

## Run

```sh
npm run test:e2e            # everything: infra + `npx playwright test`
npx playwright test         # when the dev servers are already running
npx playwright test --project=desktop
npx playwright test --project=mobile   # full booking flow at Pixel 5 size
npx playwright show-report  # HTML report with traces/screenshots on failure
```

## How it works

- `e2e/global-setup.ts` — starts the in-memory replica set (`testset`),
  writes its URI + server PIDs to `e2e/.test-env.json`, creates the local
  CDN dirs, writes the `.env.local` API-host overrides (see below),
  rebuilds the backend if `dist` is stale, seeds the dev dataset
  (`seed-dev`: supplier, locations, cars, customer, admin), then runs the
  repo's own setup script (creates the admin user — seed-dev does NOT,
  and the backend does not create it at boot), then seeds the late-return
  fixture (`e2e/setup/seed-late-return.mjs`: an Active booking past `to`
  on the Toyota Camry, for the late-return spec — seeded directly because
  `validateBookingWindow` refuses past pickups through the API/UI), then
  starts backend (:4102), frontend (:3102) and admin (:3101) and waits
  until each answers. Server logs go to `e2e/logs/` (gitignored).
- `playwright.config.ts` has **no `webServer` entries on purpose**:
  Playwright starts webServers BEFORE globalSetup runs, so a server that
  needs globalSetup's output (the in-memory DB URI, the `.env.local`
  overrides) deadlocks waiting for a file that does not exist yet.
  Global setup owns the servers instead, and global teardown stops them.
- `e2e/helpers/test-env.mjs` — the shared LOCAL test env (dummy SMTP on
  localhost:1025, local CDN dirs under `e2e/.cdn/`, dummy JWT secret).
  No backend `.env` exists on the laptop, so the suite constructs this
  itself. **reCAPTCHA is deliberately unset** (verification stays off in
  development — setting any dummy secret would turn it on and break
  sign-in/checkout). **Stripe keys are unset** (placeholder) — see Limits.
- `e2e/setup/auth.setup.ts` — signs in once per role (admin / supplier /
  customer) from the repo-documented dev seed accounts and stores sessions
  under `e2e/.auth/` for the tests to reuse. Specs run as the customer by
  default; a spec that needs another role opens a context with that
  role's storage state (`browser.newContext({ storageState:
  './e2e/.auth/admin.json' })`).
- `e2e/setup/seed-late-return.mjs` — the late-return fixture (see above).
- `e2e/global-teardown.ts` — stops the three servers (PIDs from
  `e2e/.test-env.json`) and the in-memory mongod, deletes the `.env.local`
  overrides and removes the env file.

## Layout (QAPulse structure, copied — not forked)

- `e2e/tests/` — specs, one file per flow (`smoke`, `booking-flow`,
  `overlap`, `handover-gate`, `late-return`, `pay-balance`)
- `e2e/pages/` — Page Objects, one per app screen (customer search /
  checkout / booking; admin sign-in / dashboard / create-booking /
  booking-detail)
- `e2e/helpers/` — API client (`api.ts`), test data + env
  (`test-data.ts`, `test-env.mjs`), seeded-id resolution (`seed-ids.ts`),
  staff cash payments (`payments.ts`), signed-in user ids
  (`session.ts`), Mailpit (`mailpit.ts`)
- `e2e/setup/` — auth setup (storage state) + late-return seeder

## First suite (the five round-10 flows)

| Spec | Flow |
|---|---|
| `booking-flow.spec.ts` | (a) full book → pay → return → refund (desktop AND mobile — Pixel 5) |
| `overlap.spec.ts` | (b) overlap rejection — admin create AND customer checkout refuse an overlapping reservation; back-to-back allowed |
| `handover-gate.spec.ts` | (c) handover gate — a conflicted draft must NOT go Active via payment + handover |
| `late-return.spec.ts` | (d) late-return availability — a car out on a late (never returned) rental must NOT be bookable and must NOT count as available; bookable again after return + completion |
| `pay-balance.spec.ts` | (e) pay-balance guards (403 non-driver, 409 zero balance) + charge-approved and settlement notifications |
| `smoke.spec.ts` | harness smoke: API health, frontend + admin serving |

Flows (d) and (e) test Wave-6 code (late-return predicate, pay-balance
endpoints, charge/overdue customer notifications) — they only go green on
a tree that contains the Wave-6 changes. Each spec uses a different seed
car (Golf / Model 3 / X3 / Camry / Mustang) so the specs never interfere
with each other through shared cars.

Each new gap-hunt round adds its P1s here as regression tests.

## Limits (known)

- **Pay-balance card flow needs Stripe test keys.** The local env has no
  Stripe keys (placeholder default), so the suite covers the pay-balance
  guards (403 non-driver, 409 zero balance) and the notification legs,
  but the live card charge through Stripe Elements is out of scope until
  Stripe test keys are provided for the local env.
- **Mail IS captured.** SMTP points at localhost:1025 — the Docker dev
  stack's Mailpit catcher. Notification tests assert via the
  NotificationDelivery records and, for mail, via Mailpit's API
  (http://127.0.0.1:8025); nothing is delivered for real, and tests must
  filter by recipient/subject (Mailpit is shared with the coordinator's
  runs) and never delete messages.
- **Seed data is the dev seed** (2 locations, 5 cars, 4 bookings), not the
  live TEST seed — tests discover cars/locations via the API.
