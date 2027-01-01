/**
 * Full-SAAS gap hunt 2026-12-24 (Track C) - role money masking +
 * approval anti-splitting.
 *
 * Default ruling applied (reversible, flagged for Electri): Mechanic
 * sees no money amounts at all (their surface is cars/inspections);
 * CounterAgent sees the amounts needed to collect on a booking but not
 * agency aggregates (revenue, treasury, reports - already permission
 * gated) and not client identity documents in lists; ReadOnly is the
 * audit role and keeps read access (masking it would defeat its job).
 * Masking is server-side field removal, never UI hiding.
 *
 * R27 (gap-hunt #1) - the mask is DEEP. The old top-level field list
 * never descended into the read-model nests the booking detail
 * attaches (whatsappPayment amountDue/chargeAmountDue/pendingClaim
 * + agency bankDetails IBAN / supplier RIB, postedPayments,
 * refundableDeposit, financialSnapshot.amountDueNowInPaymentCurrency
 * / fxRate, the populated car's prices/deposit, supplier
 * priceChangeRate/rib, amendment/early-return/agent money, ...), so
 * the one role ruled to see no money read all of it. The walker now
 * copies the whole row recursively and deletes every money/bank key
 * at any depth (arrays included), so the next attached read-model
 * cannot leak by default just by nesting. Non-money siblings
 * (reference, dates, car/driver names, delivery address/phone,
 * boolean options, status flags) survive untouched.
 */
export type MaskRole = 'owner' | 'manager' | 'counterAgent' | 'accountant' | 'mechanic' | 'readOnly' | string

/**
 * Money/bank keys deleted at ANY depth for the masked role.
 * Grouped: booking + receivable read-model, WhatsApp payment,
 * financial snapshot, deposit/settlement/refund trail, damage /
 * insurance, amendment / early-return / agent commission, and the
 * populated car + supplier money fields a booking row embeds.
 */
export const MONEY_FIELDS = [
  // booking + receivable read-model
  'price', 'originalPrice', 'oneWayFee', 'outstandingBalance', 'depositHeld',
  'rentOutstanding', 'cashToCollect', 'paidAmount', 'total', 'subtotal',
  'taxAmount', 'heldRentAmount', 'amount', 'balance', 'revenue',
  'depositPaid', 'depositDue', 'postedPayments', 'refundableDeposit',
  'rentPaid', 'chargeCredits', 'depositPayments', 'overpaidAmount',
  // WhatsApp payment + agency bank identity (Owner/Admin-only surface)
  'amountDue', 'chargeAmountDue', 'rib', 'iban', 'swiftBic',
  // financial snapshot (incl. the payment-currency twin + FX rate)
  'rentalTotal', 'depositAmount', 'amountDueNow', 'amountDueNowInPaymentCurrency',
  'deliveryFee', 'collectionFee', 'fxRate', 'fxSource', 'fxAt',
  // deposit settlement / disposition / breakdown carry / insurance
  'keptAmount', 'returnedAmount', 'heldAmount', 'carryOverDeposit',
  'carryOverRentCredit', 'franchiseAmount', 'franchiseReducedAmount',
  'franchiseBuybackDailyRate', 'liabilityCap', 'fee', 'depositKept',
  // refund / cancel / no-show money trail
  'refundedRent', 'refundedDeposit', 'refundedCharge', 'partialRefundAmount',
  'forfeitedAmount', 'pendingRefundAmount', 'keptPerD2', 'refundedAmount',
  // damage devis
  'devisAmount', 'clientLiability',
  // amendment / early-return price basis
  'rentalTotalBefore', 'rentalTotalAfter', 'priceDelta', 'basisDailyRate',
  'adjustedRentalTotal', 'originalRentalTotal',
  // populated car prices + supplier rate (booking-embedded copies;
  // the public car surface keeps its own canSeeCarCredit ruling)
  'dailyPrice', 'discountedDailyPrice', 'hourlyPrice', 'discountedHourlyPrice',
  'biWeeklyPrice', 'discountedBiWeeklyPrice', 'weeklyPrice',
  'discountedWeeklyPrice', 'monthlyPrice', 'discountedMonthlyPrice',
  'deposit', 'purchasePrice', 'priceChangeRate',
  'insuranceAmount', 'vignetteAmount', 'technicalInspectionAmount', 'gpsAmount',
  'financingPaidAmount', 'instalmentAmount', 'downPayment', 'remainingAmount',
  // provider payment identifiers (no payment job for this role; the
  // capability-only view already strips the same set)
  'paymentIntentId', 'payBalancePaymentIntentId', 'paypalOrderId',
  'customerId', 'settledAmount', 'refundProviderReference',
  'refundProviderReferences',
  // R36 money growth — promo/extras money (extra names stay: the
  // mechanic prepares the child seat; its price does not travel)
  'unitPrice', 'discountAmount', 'extrasTotal', 'promoDiscount',
] as const

/**
 * Nests deleted wholesale: every field inside is money, bank
 * identity, or a mixed audit value that can carry a price
 * (ownerControlAudit old/new values, depositOverride cap/amount,
 * late-fee / uncharged-extras acknowledgements, agent commission
 * mode+value+amount, partial-cancel refund leg).
 */
export const MONEY_NESTS = [
  'whatsappPayment', 'bankDetails', 'pendingClaim', 'dateBasedPrices',
  'ownerControlAudit', 'depositOverride', 'lateFeeAcknowledgement',
  'unchargedExtrasAcknowledgement', 'partialCancelRefund', 'agent',
  'financing', 'promo', 'pricingBreakdown', 'moneySummary',
] as const

/**
 * Ambiguous keys: a NUMBER under one of these is a car fee / cap /
 * commission value, a boolean/string/array is a booking option or a
 * location value and stays. Deleted only when numeric.
 */
const NUMERIC_ONLY_MONEY_FIELDS = new Set([
  'cancellation', 'amendments', 'theftProtection', 'cap', 'value',
])

const MONEY_FIELD_SET = new Set<string>(MONEY_FIELDS)
const MONEY_NEST_SET = new Set<string>(MONEY_NESTS)

export const roleSeesMoney = (role: MaskRole | undefined): boolean => role !== 'mechanic'

const isPlainRow = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  if (value instanceof Date) {
    return false
  }
  // BSON ObjectId / Decimal128 etc. serialise as scalars; never walk
  // (or rebuild) them - rebuilding would corrupt the id on the wire.
  if ((value as { _bsontype?: unknown })._bsontype) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const maskDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => maskDeep(item))
  }
  if (!isPlainRow(value)) {
    return value
  }
  const copy: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (MONEY_NEST_SET.has(key) || MONEY_FIELD_SET.has(key)) {
      continue
    }
    if (NUMERIC_ONLY_MONEY_FIELDS.has(key) && typeof inner === 'number') {
      continue
    }
    copy[key] = maskDeep(inner)
  }
  return copy
}

/**
 * Return a deep copy with money/bank fields removed at every depth
 * for roles that must not see them. Other roles get the row itself,
 * unchanged (owner/manager/counter/accountant/readOnly surfaces are
 * byte-identical to before).
 */
export const maskMoneyForRole = <T extends Record<string, unknown>>(row: T, role: MaskRole | undefined): T => {
  if (roleSeesMoney(role) || !row || typeof row !== 'object') {
    return row
  }
  const copy = maskDeep(row) as Record<string, unknown>
  copy.moneyMasked = true
  return copy as T
}

/**
 * Anti-splitting: approval is required when a single amount reaches
 * the threshold OR the actor's same-day aggregate (including this one)
 * reaches it. Repeated 9,999 discounts under a 10,000 threshold queue
 * from the second one. Pure; caller supplies today's prior total.
 */
export const approvalRequiredWithAggregate = (
  amountMad: number,
  priorTodayMad: number,
  thresholdMad: number,
): boolean => {
  const amount = Number(amountMad)
  if (!Number.isFinite(amount)) {
    return true // fail closed, mirror approvalPolicy
  }
  if (amount >= thresholdMad) {
    return true
  }
  const prior = Number.isFinite(priorTodayMad) ? Math.max(0, priorTodayMad) : 0
  return prior + amount >= thresholdMad && prior > 0
}

/** Casablanca calendar day key (Morocco is permanently UTC+0). */
export const casablancaDayKey = (date: Date): string => date.toISOString().slice(0, 10)
