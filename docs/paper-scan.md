# Client paper scan auto-fill — design + phase 1 (28 Dec 2026)

Scan a client's paper (CIN, permis, carte grise, RC, facture), read it
**on the device**, propose the form values, and let the operator
confirm each one. **Never auto-save**: a proposal only fills the open
form after the operator ticks it and presses Fill; the form's own
Save stays the only write path.

Phase 1 (this slice) ships the safety core every OCR engine needs:
`admin/src/utils/paperScan.ts` (pure parser, no network, no storage),
`admin/src/components/PaperScanReview.tsx` (confidence review gate),
wired into Create client identity. The operator pastes OCR text.
Phase 2 plugs a self-hosted in-browser OCR engine into the same
review gate (below) — no parser or UI change needed.

## OCR options, free/local only

| Option | Where it runs | FR/AR | Licence | Cost | Verdict |
|---|---|---|---|---|---|
| **Tesseract.js** (WASM worker) + `fra`/`ara` traineddata, **self-hosted** (worker/core/lang served from our own origin, never CDN) | Browser, offline after first load (~1 MB core + ~0.7 MB fra + ~1.7 MB ara) | Yes, both; returns word confidence | Apache-2.0 | $0 | **Phase 2 pick.** Only option that keeps identity photos off every server with zero infra. Weak on skewed/low-light photos — mitigated by MRZ check digits + review gate + retake guidance. |
| PaddleOCR PP-OCRv5 (latin + arabic rec models, ONNX via RapidOCR / onnxruntime-web) | Browser (WASM, heavier) or own server (Python) | Yes, separate latin/arabic models | Apache-2.0 | $0 + our CPU | Better accuracy on photos, but ~8 MB per rec model + detector, two-model routing for FR+AR cards, more moving parts. Revisit if Tesseract field accuracy on synthetic-then-consented samples is < 90% on numbers/dates. Server variant only on our own VPS, never a third-party API. |
| Browser Shape Detection `TextDetector` | Chrome/Android only, flag-gated | Device-dependent | — | $0 | Opportunistic fast path where available; cannot be the base (desktop Chrome/Firefox/Safari lack it). |
| Cloud OCR / vision LLM APIs (Google/Azure/AWS/…) | Third-party, abroad | Yes | — | per page | **Rejected.** Identity documents leaving the device = CNDP transfer problem (below) + per-page cost + vendor lock. Not for CIN/permis. |
| MRZ-only reading (no OCR engine) | Browser | Latin MRZ only | — | $0 | Already in phase 1 parser: TD1 check digits validate CIN number/birth/expiry. The strongest signal on a CNIE; keep even after phase 2. |

Phase 2 acceptance before bundling Tesseract.js: pin exact version,
self-host worker/core/lang files (CSP `worker-src 'self'`), lazy-load
only when the scan panel opens (never in the main bundle), measure
field accuracy on synthetic cards + consented staff papers, keep the
paste-text fallback. No dependency was added in phase 1.

## Privacy — Morocco (law 09-08 / CNDP), design consequences

Not legal advice; the product rules below follow the law's shape and
must be confirmed with the CNDP filing for each deployment:

- A CIN number is a **national identity number**: processing it needs
  the CNDP formality for that category (prior authorisation regime
  for national-ID processing), on top of the general prior
  declaration. The agency (controller) owns that filing; GA/Kepoli/
  Garage must ship the paperwork pack (purposes, retention, rights)
  with the feature, not after it.
- **Consent + information first** (art. 4–5): tell the client why the
  paper is scanned, what is kept (typed fields; photo only if the
  agency chooses to file it in the existing private document store),
  for how long, and their access/rectification rights. GA already has
  consent fields on the client record — scan flow must not bypass
  them.
- **No transfer abroad** (art. 43–44): sending a CIN photo to a
  foreign OCR/cloud API is a transfer to a non-listed country for US
  vendors and needs express consent or CNDP authorisation. Local OCR
  removes the question entirely — this is the deciding argument.
- **Minimisation**: read only the fields the form needs; never parse
  or store filiation, civil-status act number, CAN code, fingerprint
  data, or the photo itself by default. Clear wipes the pasted text
  from memory; nothing is written to localStorage/IndexedDB/logs.
- **Security + retention** (art. 23–24): filed document images stay
  in the existing private, agency-scoped document store (no public
  CDN), access-logged; retention tied to the rental/contract need,
  then deleted. OCR text is never logged server-side (it never
  reaches the server).
- Accuracy is a legal duty too (art. 3: data must be accurate) —
  hence confidence review and never auto-save.

## Confidence review, never auto-save

- Every proposal carries confidence 0–1: MRZ with valid check digit
  0.95, label-anchored 0.85–0.92, shape-only pattern 0.65–0.85,
  failed check digit / amount mismatch ≤ 0.55. Engine mean
  confidence scales all proposals down on a blurry photo.
- Only ≥ 0.85 with no warning starts ticked. Everything else starts
  unticked; every value stays editable before Fill.
- Warnings, not silent fixes: expired paper, under-18 birth date,
  HT+TVA ≠ TTC, two different values for one field, unknown paper
  type, low OCR confidence ("retake flat, good light").
- Fill copies ticked values into the open form only. Duplicate
  CIN/passport checks, zod validation and the Save button behave
  exactly as for typed values.

## Field mapping

GA fields exist today (client identity pack + fiscal identity + car
identity); Kepoli (Django, trade templates) and Garage (Django, shop
PC) reuse the same proposal names, mapped to their own models.

| Paper | Proposal field | GA today | Kepoli | Garage |
|---|---|---|---|---|
| CIN | `fullName`, `birthDate`, `location` | User.fullName / birthDate / location | Customer name / birth date / address (driver + B2B client) | Client name / birth date / address |
| CIN | `cinNumber`, `cinExpiry` | User.cinNumber / cinExpiry | Customer CIN + expiry | Client CIN + expiry |
| Permis | `licenseNumber`, `licenseExpiry`, `licenseIssueDate`, `licenseCategories` | User.licenseNumber / licenseExpiry (issue/categories: proposal only, no column yet) | Driver licence no./expiry/categories (Rihla papers check) | Client licence (courtesy car) |
| Carte grise | `licensePlate`, `make`, `model`, `year`, `fuel`, `seats` | Car.licensePlate / make / model / year / seats (fuel: proposal only) | Delivery vehicle plate/make/model | Vehicle plate/make/model/year/fuel |
| Carte grise | `vin`, `fiscalPowerCv`, `firstCirculationDate`, `ownerName`, `carteGriseExpiry` | proposal only (no column yet) | vehicle file | Vehicle VIN / fiscal power / first circulation / owner |
| RC | `companyName`, `registreCommerce`, `ice`, `identifiantFiscal`, `patente`, `fiscalAddress`, `city`, `capital` | User (supplier) company/fiscal fields: ice, registreCommerce, identifiantFiscal, patente, fiscalAddress, city | Business onboarding (restaurant/shop legal identity) | Shop legal identity + supplier file |
| Facture | `invoiceNumber`, `invoiceDate`, `sellerName/Ice/Rc`, `clientName/Ice`, `amountHt/Tva/Ttc` | proposal only → expense/invoice draft after review (never a posted expense) | Supplier purchase draft | Parts purchase draft (stock + facture file) |

New columns (GA `vin`, `fuel`, licence issue/categories; facture
draft) are separate, reviewed schema slices — phase 1 deliberately
adds none.

## What phase 1 does not do

- No image OCR yet (paste text), no camera capture, no PDF.
- No backend endpoint, no schema change, no dependency.
- Wired into Create client only; Update client, Create car
  (carte grise), supplier fiscal (RC) and expense facture reuse the
  same component with their `allowedFields` in follow-up slices —
  coordinated after the expense worktree lands, to avoid conflicts.
- Arabic UI strings need the native check like every new string;
  parser Arabic labels/digits are covered by synthetic checks.

Checks: `cd admin && node scripts/check-paper-scan.mjs` (synthetic
papers only). Never test with a real client's paper in fixtures,
screenshots or logs.
