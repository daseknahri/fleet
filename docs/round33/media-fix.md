# GA R33 media + analytics-privacy fix (gap-hunt #2 + #3)

Base `8be36d86`, branch `gap-hunt/ga-autopilot-r33-media-20261229`,
worktree `D:\Temp\ga-autopilot-r33-media`. Local only: prod and the
eye stack untouched, nothing deployed or merged.

## #2 Car photo derivatives / cache

Problem: cover/gallery uploads were stored once, full-size, in the
public cars store and served as-is (multi-MB cards, EXIF/GPS
metadata public), with `express.static` default cache headers
(maxAge 0, revalidate every visit).

Fix:
- New backend dep `sharp` 0.35.6 (musl prebuilds for the Alpine
  image; `npm ci` lockfile updated).
- `backend/src/utils/carImageDerivatives.ts`: bounded WebP
  derivatives 320/640/1280w, quality 80, EXIF rotation applied,
  metadata stripped, never enlarged, decode bounded by
  `limitInputPixels` 40 MP, tmp+rename writes, libvips cache off
  (one-shot generation; cached handles block file deletion on
  Windows).
- Originals preserved byte-identical in a new PRIVATE store
  `env.CDN_CARS_PRIVATE` (sibling `cars-private/` of the public
  cars store, same derived pattern as car-documents: no new env
  var, existing CDN volume/backup covers it, never mounted
  statically). Create / update-cover / gallery upload all write
  original-private + derivatives-public; a corrupt/oversize image
  is a 400 before anything is referenced. Update-cover now
  validates and stores the new image BEFORE removing the old one
  (previously a rejected replacement deleted the cover first).
- Deletion (cover, gallery, car purge, supplier/user cascade)
  removes private original + legacy public original + all
  derivatives via `carImageStoredPaths`/`removeCarImageFiles`
  (non-basename stored names own no path).
- Public CDN mounts (users/cars/locations) go through
  `publicCdnStatic`: `Cache-Control: public, max-age=31536000,
  immutable` + `nosniff`, `index:false`, dotfiles denied.
  Filenames are unique per upload and never overwritten, so
  immutable is safe. Private stores stay unmounted.
- Frontend/admin/mobile render derivatives with `srcset`
  (`utils/carImage.ts` in each app, widths in sync with backend):
  storefront card 640w + srcset/sizes, pickers, admin list/media/
  cover preview, mobile card. `SafeImage` falls back srcset ->
  original URL -> placeholder, so a pre-backfill legacy row still
  shows its (still public) original instead of blanking.
- Backfill: `backend/scripts/backfill-car-image-derivatives.mjs
  --public-dir <cars> --private-dir <cars-private> [--apply]`.
  Dry-run by default (writes/moves nothing, JSON summary);
  `--apply` generates missing derivatives first, then moves
  public originals private, never overwriting a private clash
  (reported), corrupt files reported and left. Idempotent.

Deploy-batch note (not done here): run backfill dry-run against
the prod CDN volume, read counts/clashes/failures, then `--apply`
in the same batch as the deploy; until then legacy originals stay
public and cards fall back to them.

## #3 Analytics privacy disclosure

Problem: Histats was a hardcoded counter/hostname list while
privacy + cookie pages claimed Histats unconditionally; Google
Analytics was env-gated but never disclosed, and its env vars
were not forwarded into the Docker build at all (GA could never
turn on). A client copy would disclose the wrong providers.

Fix:
- `frontend/src/config/analytics.ts` is the single env-driven
  resolver: `VITE_BC_HISTATS_ENABLED/_COUNTER_ID/_HOSTNAMES` +
  `VITE_BC_GOOGLE_ANALYTICS_ENABLED/_ID`. Defaults reproduce
  current prod exactly (Histats 5069485 on the gestionauto
  hostnames, GA off). Blank/non-numeric counter or blank
  hostnames disables Histats; GA needs the flag AND a real
  `G-…` id (the `G-XXXXXXXXXX` placeholder never loads).
- Loaders read the same config (`env.ANALYTICS`): `histats.ts`
  no longer hardcodes counter/hostnames; GA enablement/id derive
  from the resolver.
- Privacy paragraph + sharing fragment and the cookie-policy
  sentence are generated from that config in fr/ar/en/es
  (`frontend/src/lang/analyticsDisclosure.ts`): none / Histats
  only / GA only / both — exactly what loads, nothing else.
- Env forwarded end to end: `frontend/Dockerfile` ARG/ENV +
  `docker-compose.prod.yml` build args (defaults = current prod)
  + `.env.example`/`.env.docker(.example)`.
- Provision pack (`scripts/provision-client.mjs`) ships analytics
  DISABLED for a new client (never another client's counter),
  with a checklist step: own counter/property or stay disabled,
  verify `/privacy` + `/cookie-policy` name exactly the enabled
  providers after deploy. `docs/provisioning-client.md` table row
  added.

## Verification (targeted, this worktree)

- Jest `backend/__tests__/gaR33MediaAnalytics20261229.test.ts`:
  15/15 — derivative sizes/format/no-enlarge/corrupt/original
  byte-identical, stored-paths/traversal, srcset URLs, header pin
  via supertest (`public, max-age=31536000, immutable`, nosniff,
  dotfile never served, miss 404), analytics env variants
  (prod defaults / disabled / GA-only / both / blank-counter) and
  disclosure in 4 languages, provision-disabled + forwarding pins.
  Run with a noop globalSetup override (pure suite, no DB; the
  stock globalSetup needs a test DB + admin env).
- Regression Jest: R24 provision/compose parity + R32 deploy
  suites 22/22.
- Backend `npm run build` (tsc + babel) pass; frontend
  `npm run build` (tsc + vite) pass; admin `npm run build`
  (tsc + vite) pass. ESLint on new/changed core files: 0 errors
  (pre-existing warnings in carController/Car.tsx untouched).
- Backfill spot on a synthetic legacy photo: dry-run reported
  3 derivatives + 1 privatize and wrote nothing; `--apply`
  created the 3 WebP derivatives and moved the original private;
  second `--apply` idempotent (`alreadyComplete: 1`).
