# Partenaires / sous-location / hors-flotte — design (GATED, not built)

28 Dec 2026, MATRIX P1.14. **Gate: Electri/ZHO must confirm the job is
real** (borrow/lend cars between agencies + settle mutual balances).
Until then: `GA_FEATURE_PARTNERS_SOUS_LOCATION` stays off (default),
no routes, no nav, no model writes. This document is the exact build
spec so the slice can start the day the answer is yes — it is NOT a
merge-ready build and must not be enabled on Car-Pro's say-so.

## Gate questions (ask Electri/ZHO, record answers verbatim)
1. Do you borrow cars from another agency when yours are all out? How
   often per month, from how many agencies?
2. Do you lend your cars to other agencies? Who insures, who pays
   fines/damage during the loan?
3. How is the price set (per day fixed, % of client price, negotiated
   per rental)? Who collects from the client?
4. How do you settle (cash per rental, monthly net balance, offset
   against cars they borrowed from you)?
5. Whose contract does the client sign — yours or the partner's?
   Does the partner's legal identity (ICE/RC/IF/patente/CNSS) print?
6. What paper exists today (WhatsApp message, notebook, printed
   sous-location contract)?

## Data model (when gated on)
- `PartnerAgency` { supplier (tenant scope), name, legalName, ice,
  rc, identifiantFiscal, patente, cnss, rib, address, city, phone,
  whatsapp, email, stampFile?, signatureFile?, active, deletedAt }
  Unique: (supplier, ice) when ice present. Tenant scope from session
  only; foreign ids 404.
- `PartnerCarLoan` { supplier, partner, direction: 'borrowed'|'lent',
  car? (own car when lent; null when borrowed), externalCar:
  { name, licensePlate, dailyRate } (borrowed), booking? (client
  contract it served), from, to, dailyCost, totalCost (snapshot at
  close), status: 'open'|'closed'|'cancelled', notes }
  Borrowed car is hors-flotte: it must NOT enter fleet utilisation
  denominator, availability, or storefront. Overlap guard applies to
  the booking, not to a fleet car.
- `PartnerLedgerEntry` (append-only) { supplier, partner, loan?,
  kind: 'loan-cost'|'loan-income'|'settlement-in'|'settlement-out'|
  'adjustment', amount (signed, MAD centimes), date, method?,
  reference?, idempotencyKey (tenant+actor+purpose namespaced),
  createdBy } Balance = Σ entries; never edit, reverse with an
  adjustment entry. Settlement posts a Cash Journal leg exactly once
  (money counted once: ledger is the partner proof, journal is the
  drawer proof — reports never sum both).
- Booking link: `booking.partnerLoan` optional; contract print gains
  a sous-location block (partner legal identity + stamp/signature)
  only when the loan is borrowed-direction AND gate Q5 says partner
  identity prints.

## API (all tenant-scoped, role-gated)
- CRUD `/api/partners` (Owner/Manager manage; Accountant read;
  Counter/Mechanic none — partner money is credit-class masking).
- `POST /api/partners/:id/loans`, `POST .../loans/:loanId/close`
  (snapshot totalCost, append ledger entry idempotently).
- `GET /api/partners/:id/ledger` (balance + entries),
  `POST /api/partners/:id/settle` { amount, method, idempotencyKey }
  refuses amount > |balance| unless explicit overpay-to-credit.
- Reports: partner balance is a receivable/payable line, never
  revenue; borrowed-car collected rent stays revenue, loan cost is
  an expense dated at close (contract-linked expense door).

## UI
- Nav "Partenaires" only when flag on AND role can read.
- Partner page: identity form (legal fields), mutual balance card
  ("ce que vous vous devez": they owe you / you owe them, one signed
  number + direction label), loans list, settle button.
- Create-booking: hors-flotte toggle → pick partner + external car
  (name/plate/daily cost) instead of fleet car; sous-location badge
  on booking detail; deposit rules unchanged (deposit ≠ income).
- i18n fr/en/ar/es, Arabic RTL, 390px walk, exact-head eye gate.

## Money/tenant invariants (skills: saas_money_integrity,
multitenant_rbac_isolation)
Counted once; idempotency replay returns original; cross-tenant
partner/loan ids 404; masked fields absent from API for
Counter/Mechanic (list, detail, export, PDF); audit trail on
close/settle; trash refuses partner with open loan or non-zero
balance.

## Loan amortisation import (P1.15) — prototype shipped, save gated
Shipped 28 Dec: pure parser `backend/src/utils/loanScheduleImport.ts`
+ preview endpoint (ManageExpenses+ReadReports) + review dialog.
It writes nothing. Remaining gated steps before save is enabled:
1. PDF text extraction dependency decision (pdf-lib cannot extract
   text; evaluate a maintained extractor, FR/AR tables, file-size
   and privacy limits) — paste-text works meanwhile.
2. Save design: reviewed rows → car financing fields (lender,
   instalment, start, count, balance) + past instalments marked paid
   ONLY as explicit per-row operator confirmation, each creating its
   expense/payment through the existing record-payment door with
   idempotency keys `loan-import:<carId>:<dueDate>`; replay-safe.
3. Duplicate guard vs existing financing (same car + lender + first
   due date → refuse, show existing).
4. Eye gate on the review screen with a real bank table sample.
