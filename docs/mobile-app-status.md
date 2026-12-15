# Mobile app status — PARKED (2026-12-15, R29 assessment)

**Verdict: park. Do not promise, demo or sell the mobile app** until the
revival checklist below is done. The code stays in the repo; nothing is
deleted. The customer web storefront (mobile-responsive) is the mobile
story for now.

## Evidence (read-only assessment, 2026-12-15)

- Last touched 2026-12-10 (`7e292bad`, an audit-list commit); the last
  functional change was 2026-11-16. It predates the R18–R29
  auth/money/presentation hardening of the web apps.
- It still compiles: `npx tsc --noEmit` in `mobile/` exits 0. That is
  the only green signal; it has never been run against the current API
  in this programme.
- No Arabic: `mobile/lang/` has fr/en/es only, while admin, frontend
  and backend are at full fr/en/ar/es parity (see
  `scripts/check-i18n-parity.mjs`).
- Broken against the current API: `mobile/services/UserService.ts`
  calls `/api/check-password/:id/:password` (password in the URL path);
  the backend route is `POST /api/check-password/:id` with the password
  in the body. That flow cannot work as-is.
- Missing the current payment story: checkout knows pay-later but has
  no WhatsApp payment declaration and does not read
  `paymentProviders` from `/api/settings`, so it can present online
  payment options the server cannot take (the exact flaw R28 fixed on
  the web checkout).
- Upstream identity throughout: app name/slug/scheme `BookCars`,
  bundle id/package `com.bookcars`, EAS owner `aelassas` with the
  upstream project id and update URL, placeholder Stripe merchant id,
  Facebook app id and Google client id in `app.json`, and
  `.env.example` pointing at `https://bookcars.ma:4002` with
  `BC_BASE_CURRENCY=USD`.
- Not buildable as a store binary today: no `mobile/.env`, no
  `google-services.json`, no `GoogleService-Info.plist` (both are
  referenced by `app.json`).

## Revival checklist (in order, before any client promise)

1. Rebrand: name, slug, scheme, bundle id/package, icons/splash, EAS
   project under our account, store listings.
2. Point `BC_API_HOST`/CDN at the agency deployment; MAD base currency;
   real Stripe/Google/Facebook credentials or remove those sign-ins.
3. Add Arabic (`mobile/lang/ar.ts`) and RTL check; extend the parity
   script to cover mobile.
4. Fix check-password to the POST-body contract; audit every
   `/api/...` call in `mobile/services` against current routes.
5. Checkout parity with web: `paymentProviders` honesty, WhatsApp
   declaration panel, deposit/pay-later copy fr/ar/en/es.
6. Run it: Expo dev build on a real Android phone against the local
   stack, typed customer login, search → checkout (pay-later +
   WhatsApp) → bookings, zero console errors; then a preview EAS
   build. Only then does it enter the sales story.
