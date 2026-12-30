import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import { normalizePhone } from '../utils/clientAttention'
import { bookingSummary } from '../utils/outboundApi'
import { emitWebhookEventInBackground, hasActiveWebhookEndpoints } from '../utils/webhookDispatch'

export const BOOKING_EXPIRE_AT_INDEX_NAME = 'expireAt'

const bookingSchema = new Schema<env.Booking>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'User',
      index: true,
    },
    // GA-PAR-02: human contract reference (GA-YYMMDD-NNNN), allocated
    // atomically at creation from the per-agency/per-day Counter sequence
    // (see utils/bookingReference). Optional: bookings created before this
    // field existed keep no reference and fall back to their _id in the UI
    // and on the contract snapshot. No backfill/migration is performed.
    reference: {
      type: String,
      trim: true,
    },
    car: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Car',
    },
    driver: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'User',
      index: true,
    },
    pickupLocation: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Location',
    },
    dropOffLocation: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Location',
    },
    from: {
      type: Date,
      required: [true, "can't be blank"],
    },
    to: {
      type: Date,
      required: [true, "can't be blank"],
    },
    lifecycle: {
      type: String,
      enum: Object.values(bookcarsTypes.ContractLifecycle),
      default: bookcarsTypes.ContractLifecycle.Draft,
      index: true,
    },
    // User rulings 18 Dec 2026: reservation channel (staff-filled
    // whatsapp/phone/walkIn, website auto-stamped by checkout),
    // deposit method (cash/wire only), breakdown close+link record.
    channel: {
      type: String,
      enum: Object.values(bookcarsTypes.BookingChannel),
    },
    depositMethod: {
      type: String,
      enum: Object.values(bookcarsTypes.DepositMethod),
    },
    breakdown: {
      closedAt: { type: Date },
      closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      reason: { type: String, maxlength: 1000 },
      replacementBooking: { type: Schema.Types.ObjectId, ref: 'Booking' },
      previousBooking: { type: Schema.Types.ObjectId, ref: 'Booking' },
      settlementStatus: { type: String, enum: ['held', 'settled'] },
      settledAt: { type: Date },
      settledBy: { type: Schema.Types.ObjectId, ref: 'User' },
      // Full-SAAS 2026-12-24 (Track B): deposit/rent carried to the
      // replacement, so held money is never re-collected or lost.
      carryOverDeposit: { type: Number, min: 0 },
      carryOverRentCredit: { type: Number, min: 0 },
      carryOverMethod: { type: String, maxlength: 32 },
      carryError: { type: Boolean },
    },
    insurance: {
      type: { type: String, enum: Object.values(bookcarsTypes.CarInsuranceType) },
      franchiseAmount: { type: Number, min: 0 },
      franchiseReducedAmount: { type: Number, min: 0 },
      franchiseBuybackDailyRate: { type: Number, min: 0 },
      buybackTaken: { type: String, enum: ['none', 'reduced', 'zero'] },
      // Absent liabilityCap + rcOnlyFullLiability = RC-only car, client
      // owes the full devis (no collision cover to cap it).
      liabilityCap: { type: Number, min: 0 },
      rcOnlyFullLiability: { type: Boolean },
      depositAmount: { type: Number, min: 0 },
      depositBelowFranchise: { type: Boolean },
    },
    // Owner-controls audit (19 Dec 2026): per-booking override history.
    ownerControlAudit: [{
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      reason: { type: String, maxlength: 1000 },
      field: { type: String, maxlength: 100 },
      oldValue: { type: Schema.Types.Mixed },
      newValue: { type: Schema.Types.Mixed },
    }],
    damage: {
      devisAmount: { type: Number, min: 0 },
      mechanicName: { type: String, maxlength: 200 },
      excluded: { type: Boolean },
      clientLiability: { type: Number, min: 0 },
      depositHoldStatus: { type: String, enum: ['held', 'released', 'settled'] },
      recordedAt: { type: Date },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      settledAt: { type: Date },
      settledBy: { type: Schema.Types.ObjectId, ref: 'User' },
      note: { type: String, maxlength: 1000 },
    },
    eligibilityOverride: {
      reasons: [{ type: String }],
      reason: { type: String, maxlength: 1000 },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      at: { type: Date },
    },
    depositOverride: {
      amount: { type: Number, min: 0 },
      cap: { type: Number, min: 0 },
      reason: { type: String, maxlength: 1000 },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      at: { type: Date },
      warning: { type: String, maxlength: 1000 },
    },
    noShowWorkflow: {
      callOutcome: { type: String, enum: ['wontShow', 'noAnswer', 'coming'] },
      calledAt: { type: Date },
      calledBy: { type: Schema.Types.ObjectId, ref: 'User' },
      cancelAfter: { type: Date },
    },
    status: {
      type: String,
      enum: [
        bookcarsTypes.BookingStatus.Void,
        bookcarsTypes.BookingStatus.Pending,
        bookcarsTypes.BookingStatus.Deposit,
        bookcarsTypes.BookingStatus.Paid,
        bookcarsTypes.BookingStatus.PaidInFull,
        bookcarsTypes.BookingStatus.Reserved,
        bookcarsTypes.BookingStatus.Cancelled,
      ],
      required: [true, "can't be blank"],
    },
    cancellation: {
      type: Boolean,
      default: false,
    },
    amendments: {
      type: Boolean,
      default: false,
    },
    theftProtection: {
      type: Boolean,
      default: false,
    },
    collisionDamageWaiver: {
      type: Boolean,
      default: false,
    },
    fullInsurance: {
      type: Boolean,
      default: false,
    },
    additionalDriver: {
      type: Boolean,
      default: false,
    },
    _additionalDriver: {
      type: Schema.Types.ObjectId,
      ref: 'AdditionalDriver',
    },
    price: {
      type: Number,
      required: [true, "can't be blank"],
      // R15-B11 — a negative rental total inverts receivable math.
      min: 0,
    },
    // R8-07 — the fixed baseline price reductions are measured against
    // (coordinator decision D2): captured lazily on the first
    // reduction of a snapshot-less booking.
    originalPrice: {
      type: Number,
      min: 0,
    },
    // R36 money growth — server-stamped promo snapshot. The client
    // sends the code only; discountAmount is computed server-side.
    // redeemedAt is stamped when the atomic usage counters move
    // (booking hold creation); releasedAt when cancel/refund/expire
    // returns the usage exactly once (idempotent claim in
    // utils/pricingCatalog.ts).
    promo: {
      promoId: { type: Schema.Types.ObjectId, ref: 'PromoCode' },
      code: { type: String, trim: true, uppercase: true, maxlength: 40 },
      kind: { type: String, enum: ['percent', 'fixed'] },
      value: { type: Number, min: 0 },
      discountAmount: { type: Number, min: 0 },
      redeemedAt: { type: Date },
      releasedAt: { type: Date },
    },
    // R36 money growth — server-priced extras lines snapshot
    // (catalogue name/price copied at booking time; later catalogue
    // edits never rewrite a contract).
    extras: [{
      extraId: { type: Schema.Types.ObjectId, ref: 'RentalExtra' },
      name: {
        fr: { type: String, maxlength: 120 },
        ar: { type: String, maxlength: 120 },
        en: { type: String, maxlength: 120 },
        es: { type: String, maxlength: 120 },
      },
      pricingMode: { type: String, enum: ['perDay', 'perRental'] },
      unitPrice: { type: Number, min: 0 },
      quantity: { type: Number, min: 1 },
      days: { type: Number, min: 1 },
      amount: { type: Number, min: 0 },
      _id: false,
    }],
    // R36 money growth — named server-priced lines summing exactly
    // to price (duration tiers, options, fees, extras, discounts).
    pricingBreakdown: [{
      kind: { type: String, enum: ['rental', 'option', 'fee', 'extra', 'promoDiscount', 'staffDiscount'] },
      label: { type: String, maxlength: 200 },
      amount: { type: Number },
      quantity: { type: Number },
      unitPrice: { type: Number },
      days: { type: Number },
      tierDays: { type: Number },
      _id: false,
    }],
    // R10-C11 — flat one-way fee collected at checkout.
    oneWayFee: {
      type: Number,
      min: 0,
    },
    // Delivery-to-customer / collection-from-customer (22 Dec 2026):
    // the agency brings the car to the client at the pickup time
    // and/or collects it at the return time. Each fee is folded into
    // price / financialSnapshot.rentalTotal like the one-way fee, so
    // receivable + invoice + unpaid labels already cover it. Absent
    // on legacy bookings = not requested (no migration).
    delivery: {
      requested: { type: Boolean, default: false },
      address: { type: String, trim: true, maxlength: 500 },
      phone: { type: String, trim: true, maxlength: 40, set: (value: string) => (typeof value === 'string' ? normalizePhone(value) : value) },
      fee: { type: Number, min: 0 },
    },
    // Named returnCollection, not collection: `collection` is
    // Mongoose Document.collection and must never be shadowed.
    returnCollection: {
      requested: { type: Boolean, default: false },
      address: { type: String, trim: true, maxlength: 500 },
      phone: { type: String, trim: true, maxlength: 40, set: (value: string) => (typeof value === 'string' ? normalizePhone(value) : value) },
      fee: { type: Number, min: 0 },
    },
    cancelRequest: {
      type: Boolean,
      default: false,
    },
    // F3 / W1 #9 — when the customer filed the cancel request
    // (server-stamped by cancelBooking; cleared on decide/cancel).
    cancelRequestAt: {
      type: Date,
    },
    // F3 / W1 #9 — who filed the cancel request (server-stamped).
    cancelRequestBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    // R13-LIFE-13 - why a cancel request was denied (validated 3-1000
    // chars by decideCancelRequest; cleared when a new request is
    // filed). Without it a denied request leaves no audit trail.
    cancelRequestDenyReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    cancelRequestDeniedAt: {
      type: Date,
    },
    cancelRequestDeniedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    // R10-C16 — customer amend request (mirror of cancelRequest):
    // the requested new dates / locations + reason, server-stamped.
    amendRequest: {
      type: Boolean,
      default: false,
    },
    amendRequestAt: {
      type: Date,
    },
    amendRequestBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    amendRequestFrom: {
      type: Date,
    },
    amendRequestTo: {
      type: Date,
    },
    amendRequestPickupLocation: {
      type: Schema.Types.ObjectId,
      ref: 'Location',
    },
    amendRequestDropOffLocation: {
      type: Schema.Types.ObjectId,
      ref: 'Location',
    },
    amendRequestReason: {
      type: String,
      maxlength: 1000,
    },
    // P0 2026-12-18 — the amend-request decision is stored (deny used
    // to discard its reason) and the client is notified.
    amendDecision: {
      decision: { type: String, enum: ['approve', 'deny'] },
      reason: { type: String, maxlength: 1000 },
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      requestedFrom: { type: Date },
      requestedTo: { type: Date },
    },
    // P0 2026-12-18 — agency-shared contact/call log (confirm queue,
    // return alerts): who contacted the client, how, outcome.
    contactLog: [{
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      channel: { type: String, maxlength: 40 },
      outcome: { type: String, maxlength: 200 },
      note: { type: String, maxlength: 1000 },
      context: { type: String, maxlength: 60 },
    }],
    // F4 / W1 #7 — server-stamped no-show record (mark-no-show).
    // R10-C14 — the forfeiture IS recorded: the cancellationRecord
    // carries forfeitedAmount (deposit top-up toward the first day
    // only, ruling 21 Dec 2026; the rest of the deposit is refunded).
    noShowAt: {
      type: Date,
    },
    noShowBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    // F3 / W1 #1 — staff cancellation record. The refund decision is
    // the staff member's explicit choice at approval time; the code
    // never auto-decides a refund amount (ADR-001 gated, GAPS.md §5).
    cancellationRecord: {
      reason: { type: String, maxlength: 1000 },
      cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
      cancelledAt: { type: Date },
      refundDecision: { type: String, enum: ['full', 'none', 'manual', 'partial'] },
      refundStatus: { type: String, enum: ['none', 'refunded', 'pending'] },
      rentPaid: { type: Number, min: 0 },
      depositPaid: { type: Number, min: 0 },
      refundedRent: { type: Number, min: 0 },
      refundedDeposit: { type: Number, min: 0 },
      // R7-25 — charge credits refunded on staff cancel (in neither
      // rentPaid nor depositPaid).
      refundedCharge: { type: Number, min: 0 },
      refundProviderReferences: [{ type: String }],
      refundedAt: { type: Date },
      // R10-C13 — the partial-refund amount + reason.
      partialRefundAmount: { type: Number, min: 0 },
      partialRefundReason: { type: String, maxlength: 1000 },
      // R10-C14 — deposit top-up kept on a no-show (first-day cap).
      forfeitedAmount: { type: Number, min: 0 },
      // R13-LIFE-02 — legacy: the deposit remainder owed back on
    // pre-21-Dec-2026 no-shows. New no-shows reverse the remainder
    // and record 0. The pending-refunds list + chase read this
    // figure (plus any wire refund still to send); it is cleared
    // by mark-manual-refund-done.
      pendingRefundAmount: { type: Number, min: 0 },
      // R11-N01 — first day's rent kept per D2 (cancel inside 24h of
      // pickup). 0 when D2 does not apply.
      keptPerD2: { type: Number, min: 0 },
      // R13-LIFE-04 — charges voided by the shared terminal-cancel
      // cleanup (staff cancel / status flip / no-show).
      voidedChargeIds: [{ type: Schema.Types.ObjectId, ref: 'ContractCharge' }],
      // R13-LIFE-05 — amount actually refunded by a manual refund, as
      // validated against the cancel plan by markManualRefundDone.
      refundedAmount: { type: Number, min: 0 },
      requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      requestedAt: { type: Date },
    },
    // R8-12 — partial staff-cancel progress: the legs a failed cancel
    // attempt already refunded, so a retry resumes from them instead
    // of refunding twice. Cleared when a cancel succeeds.
    partialCancelRefund: {
      attemptedAt: { type: Date },
      reason: { type: String, maxlength: 1000 },
      refundDecision: { type: String, enum: ['full', 'none', 'manual', 'partial'] },
      legs: [{
        paymentId: { type: Schema.Types.ObjectId },
        amount: { type: Number, min: 0 },
        purpose: { type: String },
        method: { type: String },
        refundProviderReference: { type: String },
        refundedAt: { type: Date },
      }],
    },
    sessionId: {
      type: String,
      index: true,
    },
    // R15 (P2-7) — guest-lookup capability: reference+email mints a
    // short-lived token whose SHA-256 hash lives here (never the raw
    // value, never returned). Rotated on every lookup, so a leaked
    // guest link dies at expiry or at the next lookup — unlike the
    // permanent checkout sessionId it used to hand out.
    guestAccessTokenHash: { type: String, select: false },
    guestAccessExpiresAt: { type: Date },
    // F4 / W1 #15 — restores upstream's sparse-unique backstop against
    // one PaymentIntent finalising two bookings (removed in GA without
    // a cited decision; the finalisation guard was the only backstop).
    // Sparse: bookings without an intent (pay-later, manual) are
    // untouched. DEPLOY PRECONDITION: the target database must be
    // checked for duplicate paymentIntentId values BEFORE deploy —
    // duplicates fail the boot (initialize() -> createIndexes()).
    paymentIntentId: {
      type: String,
      unique: true,
      sparse: true,
    },
    // R10-C02 — the open pay-balance PaymentIntent for this booking
    // (never the checkout intent in paymentIntentId): a second
    // create reuses the open intent instead of opening another
    // one, so a double-click cannot double-charge the customer.
    payBalancePaymentIntentId: {
      type: String,
    },
    customerId: {
      type: String,
    },
    isDeposit: {
      type: Boolean,
      default: false,
    },
    isPayedInFull: {
      type: Boolean,
      default: false,
    },
    ledgerVersion: {
      type: Number,
      default: 0,
    },
    paypalOrderId: {
      type: String,
    },
    // Wave 2.1 — staff confirmation of a pay-later hold: who
    // confirmed it and when (expireAt is cleared at the same time).
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: { type: Date },
    // R13-LIFE-08 — payment deadline for a confirmed pay-later hold
    // (user decision 7 Dec 2026: default 7 days before pickup,
    // immediate when pickup is within 7 days; at the deadline the
    // hold moves to a staff queue — no auto-release, no auto-no-show).
    // Reversible defaults; change them in confirmReservation.
    paymentDueBy: { type: Date },
    // R16 P3-7 — audit of explicit payment-deadline overrides (confirm
    // / re-confirm): count (bounded), who/when last, the deadline it
    // replaced, and how it was expressed. The default deadline leaves
    // this unset; the old log-only audit is now on the booking.
    paymentDueOverride: {
      count: { type: Number, min: 0, default: 0 },
      lastBy: { type: Schema.Types.ObjectId, ref: 'User' },
      lastAt: { type: Date },
      previousDueBy: { type: Date },
      source: { type: String, enum: ['date', 'days'] },
      days: { type: Number, min: 1 },
    },
    // R13-LIFE-07 — explicit deposit disposition recorded at
    // complete() when no deposit settlement is supplied: the deposit
    // was returned outside the system, or waived with a reason.
    depositDisposition: {
      kind: { type: String, enum: ['returned-outside-system', 'waived'] },
      reason: { type: String, trim: true, maxlength: 1000 },
      amount: { type: Number, min: 0 },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
    },
    // R13-LIFE-12 - disposition of an overpayment recorded at
    // complete(): refund / credit or keep (final, with a reason). The
    // amount is the receivable's overpaidAmount at completion.
    // NEW-P2-03 - refund / credit are no longer record-only: the
    // disposition sits at refundStatus 'pending' and is chased by the
    // pending-refunds list + daily reminder (rentalPaymentController
    // .pendingRefunds, autoReminders) until the money is back with the
    // customer (a Rent debit recorded for it, or mark-manual-refund-done
    // confirming the provider-dashboard refund / the credit). 'keep'
    // is final by itself (refundStatus 'none'). The ledger is untouched
    // at completion; the chase is what executes the instruction.
    overpaidDisposition: {
      action: { type: String, enum: ['refund', 'credit', 'keep'] },
      reason: { type: String, trim: true, maxlength: 1000 },
      amount: { type: Number, min: 0 },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
      refundStatus: { type: String, enum: ['none', 'pending', 'refunded'] },
      refundedAt: { type: Date },
      refundProviderReferences: [{ type: String }],
    },
    depositSettlement: {
      heldAmount: { type: Number, min: 0 },
      keptAmount: { type: Number, min: 0 },
      returnedAmount: { type: Number, min: 0 },
      method: { type: String, trim: true, maxlength: 100 },
      note: { type: String, trim: true, maxlength: 1000 },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
      // Wave 2.4 — the ledger rows this settlement posted.
      returnedPaymentIds: [{ type: Schema.Types.ObjectId, ref: 'RentalPayment' }],
      keptPaymentIds: [{ type: Schema.Types.ObjectId, ref: 'RentalPayment' }],
    },
    // Wave 2 remainder — 2.2: closing a contract with a balance still
    // outstanding. The operator supplies the reason (1–1000 chars);
    // recordedBy/recordedAt are stamped server-side. The balance stays
    // owed (the receivable does not change) — the reason only explains
    // why the contract was closed with money still due.
    closeWithBalance: {
      reason: { type: String, trim: true, maxlength: 1000 },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
      // R13-LIFE-06 — the approvals-queue record that authorised
      // closing a balance at/above the threshold, when one was required.
      approvalId: { type: Schema.Types.ObjectId, ref: 'Approval' },
    },
    // R13-LIFE-11 - a late return completed with part of the preview's
    // late fee uncharged: the amount the operator explicitly confirmed
    // completing without, stamped server-side.
    lateFeeAcknowledgement: {
      amount: { type: Number, min: 0 },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
    },
    // NEW-P2-04 - extra-km / fuel / wash preview lines completed with
    // part uncharged: the amounts the operator explicitly confirmed
    // completing without (confirmUnchargedExtras: true), stamped
    // server-side. Mirror of lateFeeAcknowledgement, per kind.
    unchargedExtrasAcknowledgement: {
      extraKm: { type: Number, min: 0 },
      fuel: { type: Number, min: 0 },
      wash: { type: Number, min: 0 },
      // R15-A2 — extras that could not be priced because the
      // handover baseline reading is missing, confirmed uncharged.
      missingBaseline: [{ type: String, maxlength: 40 }],
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
    },
    // GA-PAR-10: recorded overlap exception. Only the reason is ever
    // client-supplied (create/update payloads, Owner/Manager only — the
    // gate lives in bookingController); authorisedBy/authorisedAt are
    // stamped server-side and conflictingBooking records the booking the
    // exception overrode when identifiable. Maintenance work-order
    // conflicts can never be excepted (bookingReservationHelper).
    overlapException: {
      reason: { type: String, maxlength: 1000 },
      authorisedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      authorisedAt: { type: Date },
      conflictingBooking: { type: Schema.Types.ObjectId, ref: 'Booking' },
    },
    // R36 (gap-hunt #1): recorded staff override of an agency
    // closure / car date block. Reason client-supplied on staff
    // create only (Owner/Manager gate in bookingController);
    // authorisedBy/authorisedAt/block stamped server-side.
    dateBlockOverride: {
      reason: { type: String, maxlength: 1000 },
      authorisedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      authorisedAt: { type: Date },
      block: { type: Schema.Types.ObjectId, ref: 'DateBlock' },
    },
    // GA-PAR-11: contract amendment history. Each successful POST
    // /api/bookings/:id/amend appends exactly one row. The price basis
    // is the ORIGINAL snapshot's rate basis (the financial snapshot
    // stores no daily rate — see bookingAmendmentController): the
    // basis daily rate is snapshot rentalTotal / original rental days,
    // recorded here verbatim (basisDailyRate + basisDays) so the delta
    // stays auditable without re-pricing from today's car prices.
    amendmentHistory: [{
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      reason: { type: String, maxlength: 1000 },
      fromBefore: { type: Date },
      toBefore: { type: Date },
      fromAfter: { type: Date },
      toAfter: { type: Date },
      rentalTotalBefore: { type: Number },
      rentalTotalAfter: { type: Number },
      priceDelta: { type: Number },
      basisDailyRate: { type: Number },
      basisDays: { type: Number },
      // F4 / W1 #6 — the correction this amendment recorded, if any
      // (only the fields that actually changed are present).
      correction: {
        deliveryBefore: { type: String, maxlength: 600 },
        deliveryAfter: { type: String, maxlength: 600 },
        collectionBefore: { type: String, maxlength: 600 },
        collectionAfter: { type: String, maxlength: 600 },
        pickupLocationBefore: { type: String },
        pickupLocationAfter: { type: String },
        dropOffLocationBefore: { type: String },
        dropOffLocationAfter: { type: String },
        carBefore: { type: String },
        carAfter: { type: String },
        // R13-LIFE-09 — contract-driver change recorded by an amendment.
        driverBefore: { type: String },
        driverAfter: { type: String },
        optionsBefore: {
          cancellation: { type: Boolean },
          amendments: { type: Boolean },
          theftProtection: { type: Boolean },
          collisionDamageWaiver: { type: Boolean },
          fullInsurance: { type: Boolean },
          additionalDriver: { type: Boolean },
        },
        optionsAfter: {
          cancellation: { type: Boolean },
          amendments: { type: Boolean },
          theftProtection: { type: Boolean },
          collisionDamageWaiver: { type: Boolean },
          fullInsurance: { type: Boolean },
          additionalDriver: { type: Boolean },
        },
        // R6-35 — the deposit kept on a vehicle change despite a
        // different new-car deposit (audit surfacing).
        depositKept: { type: Number },
      },
    }],
    // Next pass - early return record. Stamped by createInspection when
    // the car comes back before its scheduled return: the rent is
    // re-priced from the ORIGINAL snapshot's rate basis (same rule as an
    // amendment), the snapshot is bumped with the adjusted total, and
    // booking.to moves to the return date so the car is free from that
    // day. No refund is implied - the overpayment surfaces in the
    // receivable and any refund goes through the existing reverse path.
    earlyReturn: {
      scheduledTo: { type: Date },
      returnedAt: { type: Date },
      scheduledDays: { type: Number },
      actualDays: { type: Number },
      basisDailyRate: { type: Number },
      adjustedRentalTotal: { type: Number },
      originalRentalTotal: { type: Number },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      recordedAt: { type: Date },
    },
    // GA-PAR-07: apporteur commission SNAPSHOT captured at booking time
    // (mode/value = the agent default or the per-contract override then in
    // force; amount computed server-side — see utils/agentCommission).
    // Later edits to the agent's default never rewrite this snapshot, and
    // the snapshot is never rendered on the contract document or invoice.
    agent: {
      agent: { type: Schema.Types.ObjectId, ref: 'Agent', index: true },
      mode: { type: String, enum: Object.values(bookcarsTypes.CommissionMode) },
      value: { type: Number, min: 0 },
      amount: { type: Number, min: 0 },
    },
    financialSnapshot: {
      version: Number,
      baseCurrency: String,
      paymentCurrency: String,
      mode: {
        type: String,
        enum: Object.values(bookcarsTypes.CheckoutPaymentMode),
      },
      rentalTotal: Number,
      oneWayFee: Number,
      deliveryFee: Number,
      collectionFee: Number,
      extrasTotal: Number,
      promoDiscount: Number,
      depositAmount: Number,
      amountDueNow: Number,
      amountDueNowInPaymentCurrency: Number,
      quotedAt: Date,
      // F2 / W4 GAP-10 — FX rate behind amountDueNowInPaymentCurrency
      // (payment-currency units per 1 base-currency unit) + its source
      // and capture time. Optional: pre-F2 snapshots carry no rate.
      fxRate: Number,
      fxSource: String,
      fxAt: Date,
    },
    // GA-PAR-12: online client signing. `signingNonce` is the revocation
    // anchor for signing links: issue mints an HMAC capability token over
    // the current nonce, revoke rotates it (every outstanding link dies),
    // and a successful signing rotates it again (the link is consumed).
    // `select: false` keeps it out of every default query/populate/
    // serialization path — it must never appear in an API response; the
    // signing controller loads it explicitly with `+signingNonce`.
    signingNonce: {
      type: String,
      select: false,
    },
    // Guided QR inspection upload: revocation anchor, same discipline.
    inspectionUploadNonce: {
      type: String,
      select: false,
    },
    // Inspection proof mode per-contract override (23 Dec 2026):
    // absent = agency default (AgencyReturnSettings), absent there =
    // legacy default. `none` requires noneReason (controller-enforced).
    inspectionProof: {
      mode: { type: String, enum: Object.values(bookcarsTypes.InspectionProofMode) },
      noneReason: { type: String, maxlength: 1000, trim: true },
      setBy: { type: Schema.Types.ObjectId, ref: 'User' },
      setAt: { type: Date },
    },

    // GA-PAR-22: trash / restore (scorecard #47). Trashed is a
    // timestamp, not a status: absent/`null` = live, set = trashed.
    // `deletedAt` is the single source of truth; there is no
    // `isDeleted` boolean. Trash writes exactly these three fields
    // and appends one `trashHistory` row; restore clears exactly
    // those three fields and appends one row (exact-reversal
    // invariant, D-22.2). Legacy rows carry none of these fields and
    // read as live with zero migration.
    deletedAt: {
      type: Date,
    },
    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    deleteReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    trashHistory: [{
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      action: { type: String, enum: ['trashed', 'restored'] },
      reason: { type: String, maxlength: 1000 },
      // Booking rows only: whether the trash money-warning fired
      // (§2.5 — posted payments / non-voided invoices present).
      hadPayments: { type: Boolean },
      hadInvoices: { type: Boolean },
    }],
    // GA-PAR-12: the recorded online signature. `file` names a PNG in the
    // private contracts store (env.CDN_CONTRACTS), served only through
    // authenticated routes; `contentHash` is the SHA-256 of the stored
    // bytes; `signedAt` is stamped server-side at signing time.
    onlineSignature: {
      file: { type: String },
      signedAt: { type: Date },
      contentHash: { type: String },
    },
    expireAt: {
      //
      // Bookings created from checkout with Stripe are temporary and
      // are automatically deleted if the payment checkout session expires.
      //
      type: Date,
      index: {
        name: BOOKING_EXPIRE_AT_INDEX_NAME,
        expireAfterSeconds: env.BOOKING_EXPIRE_AT,
        background: true,
        // R9-40 — the TTL must never hard-delete a stamped,
        // money-carrying hold: 'held' / 'refund-failed' /
        // 'provider-error' rows keep their refund trail
        // (paymentIntentId, reconciliationStatus, holdDetail) until a
        // human resolves them. A 'refunded' row stays eligible: its
        // refund already happened and its Draft invoice was voided,
        // so TTL cleanup is its designed end state. NOTE: the live
        // index predates this filter — drop + recreate it in prod
        // (same name) for the filter to take effect; Mongoose will
        // not rebuild an existing index.
        // NOTE: $nin / $ne / $not are NOT supported in partial index
        // filters (MongoDB rejects the index spec). The enum is
        // exactly four values, so the eligible set is written
        // positively: missing/null ($in:[null] matches a missing
        // field) or 'refunded'.
        partialFilterExpression: { reconciliationStatus: { $in: [null, 'refunded'] } },
      },
    },
    // R5-05 - why a Void booking is held for manual review (set by the
    // sweeper's defuse branches, cleared when the hold resolves). Lets
    // the paid-unconfirmed queue tell a held booking (retry confirms)
    // from a failed refund (refund in the provider dashboard) and from
    // a provider outage (retry re-verifies). No index, no required;
    // older held rows simply carry no reason.
    // R6-23 — 'refunded' is the terminal marker: a refunded Void
    // booking is done and the sweep skips it, so the refund is never
    // re-issued.
    reconciliationStatus: { type: String, enum: ['held', 'refund-failed', 'provider-error', 'refunded'] },
    holdDetail: { type: String },
    // R13-PAY-03 — Stripe dispute state for this booking. Set by the
    // webhook on charge.dispute.created ('open'), cleared when the
    // dispute is won, and 'lost' once the ledger leg is reversed.
    // While 'open', handover refuses 409 DISPUTE_OPEN and
    // refreshBookingPaymentStatus treats the booking as unpaid (the
    // money is clawed back at Stripe even though the ledger leg is
    // still Posted until the dispute closes). No index; legacy rows
    // read as unset (no dispute).
    disputeStatus: { type: String, enum: ['open', 'won', 'lost'] },
    disputeReason: { type: String },
    disputeAt: { type: Date },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'Booking',
  },
)

// GA-PAR-02 backstop: a reference, when present, is unique per agency.
// A literal unique+sparse compound index cannot express this: MongoDB
// indexes a sparse compound document whenever at least one key is present,
// and supplier is always present, so every reference-less booking would be
// indexed as (supplier, null) and only one could exist per agency. The
// partial filter below is the equivalent that indexes only documents whose
// reference is a string, leaving any number of reference-less bookings
// untouched while still failing a duplicate reference insert loudly.
bookingSchema.index(
  { supplier: 1, reference: 1 },
  { unique: true, partialFilterExpression: { reference: { $type: 'string' } } },
)

// Common filter for every query
bookingSchema.index({ 'supplier._id': 1, status: 1, expireAt: 1 })
// GA-PAR-22: serves both the live lists (`deletedAt: null`) and the
// trash view (`deletedAt: { $ne: null }`) per agency.
bookingSchema.index({ supplier: 1, deletedAt: 1 })
// R14 perf/list: the bookings list pre-match + sort (supplier scope,
// status set, live rows, newest first) in one index. R19: boot
// ensureRequiredIndexes() (databaseHelper) builds/audits this shape
// explicitly and /health reports it missing by name - prod
// autoIndex is off, so nothing may rely on it. Matched by key shape,
// never renamed: a same-key different-name createIndex conflicts
// with the index an earlier boot already built.
bookingSchema.index({ supplier: 1, status: 1, deletedAt: 1, createdAt: -1, _id: 1 })
// R19 (R16 residual): dashboard payment-deadline candidate scan
// (supplier scope + stored due before day-end).
bookingSchema.index({ supplier: 1, paymentDueBy: 1 }, { name: 'booking_supplier_payment_due' })
// R19 picker search resolves driver/car ids first, then matches the
// raw ObjectId fields (the 'driver._id'/'car._id' indexes below are
// dead - raw fields are ObjectIds, not subdocuments). Driver already
// carries a field-level index:true (driver_1) - naming a second
// same-key index conflicts at boot (caught in the R19 smoke), so
// only the car shape is added here; both are audited by key shape.
bookingSchema.index({ car: 1 }, { name: 'booking_car' })

// Optional filters (can combine with the above depending on frequency)
bookingSchema.index({ 'driver._id': 1 })
bookingSchema.index({ 'car._id': 1 })
bookingSchema.index({ from: 1, to: 1 }) // For date range filtering
bookingSchema.index({ 'pickupLocation._id': 1 })
bookingSchema.index({ 'dropOffLocation._id': 1 })

// If keyword is used often with regex, and performance is an issue:
bookingSchema.index({ 'supplier.fullName': 1 }) // Consider text index if full-text search is needed
bookingSchema.index({ 'driver.fullName': 1 })
bookingSchema.index({ 'car.name': 1 })

/**
 * R36 (gap-hunt #7) - outbound webhook emission. Model hooks so
 * every save() path (staff create, checkout, confirm, cancel)
 * emits exactly once per transition; bulk updateOne paths that
 * bypass save() do not emit (documented residual). Emission is
 * fire-and-forget and summary-only (bookingSummary allowlist:
 * no driver identity/contact, no documents, no bank details).
 * A booking saved inside a transaction defers emission and
 * re-checks existence, so a rolled-back booking never emits.
 * Void checkout holds are not announced as created - they are
 * not bookings yet; the transition out of Void announces.
 */
interface BookingWebhookState {
  wasNew: boolean
  prevStatus?: string
  prevLifecycle?: string
}

bookingSchema.pre('save', async function captureWebhookState() {
  const doc = this as unknown as Record<string, unknown>
  const state: BookingWebhookState = { wasNew: this.isNew }
  if (!this.isNew && (this.isModified('status') || this.isModified('lifecycle'))) {
    try {
      // Precise previous values only matter when someone is
      // listening; with no active endpoint this stays zero-cost.
      if (await hasActiveWebhookEndpoints()) {
        const previous = await Booking.findById(this._id)
          .select('status lifecycle').lean()
        state.prevStatus = previous?.status as string | undefined
        state.prevLifecycle = previous?.lifecycle as string | undefined
      }
    } catch {
      // Never fail the booking write for webhook bookkeeping.
    }
  }
  doc.__webhookState = state
})

bookingSchema.post('save', function emitWebhookEvents(doc) {
  try {
    const state = (doc as unknown as Record<string, unknown>).__webhookState as BookingWebhookState | undefined
    if (!state || !doc.supplier) {
      return
    }
    const supplierId = doc.supplier.toString()
    const data = bookingSummary(doc.toObject() as unknown as Record<string, unknown>)
    const events: Array<'booking.created' | 'booking.confirmed' | 'booking.cancelled'> = []
    const isVoid = doc.status === bookcarsTypes.BookingStatus.Void
    if ((state.wasNew && !isVoid)
      || (state.prevStatus === bookcarsTypes.BookingStatus.Void && !isVoid)) {
      events.push('booking.created')
    }
    const confirmedNow = doc.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed
      || doc.lifecycle === bookcarsTypes.ContractLifecycle.Active
    const confirmedBefore = state.prevLifecycle === bookcarsTypes.ContractLifecycle.Confirmed
      || state.prevLifecycle === bookcarsTypes.ContractLifecycle.Active
    if (!state.wasNew && confirmedNow && !confirmedBefore && state.prevLifecycle !== undefined) {
      events.push('booking.confirmed')
    }
    if (state.wasNew && confirmedNow && !isVoid) {
      events.push('booking.confirmed')
    }
    if (!state.wasNew
      && doc.status === bookcarsTypes.BookingStatus.Cancelled
      && state.prevStatus !== bookcarsTypes.BookingStatus.Cancelled
      && state.prevStatus !== undefined) {
      events.push('booking.cancelled')
    }
    if (!events.length) {
      return
    }
    const emitAll = () => {
      for (const event of events) {
        emitWebhookEventInBackground(supplierId, event, data)
      }
    }
    if (doc.$session()) {
      const bookingId = doc._id
      setTimeout(() => {
        void Booking.exists({ _id: bookingId }).then((exists) => {
          if (exists) {
            emitAll()
          }
        }).catch(() => undefined)
      }, 1500).unref()
    } else {
      emitAll()
    }
  } catch {
    // Emission must never fail the booking write.
  }
})

const Booking = model<env.Booking>('Booking', bookingSchema)

export default Booking
