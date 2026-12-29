import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import ContractCharge from '../models/ContractCharge'
import User from '../models/User'
import { currencyExponent, toMinorUnits } from './paymentAmount'
import * as logger from './logger'
import { resolveVatRatePercent, vatAmountMinor } from './fiscal'
import { postedStatusOr } from './postedStatus'
import Car from '../models/Car'
import { clampDeposit } from './depositDefaults'
import { deriveDepositFigures } from './depositState'
import type { DepositStateInput } from './depositState'

export { deriveDepositFigures, isDepositSettled } from './depositState'
export type { DepositStateInput } from './depositState'

export interface ContractReceivable {
  currency: string
  rentalTotal: number
  refundableDeposit: number
  postedPayments: number
  depositPayments: number
  approvedCharges: number
  // Wave 2.4 — posted Charge credits (kept deposit settling approved
  // charges). They reduce the outstanding balance exactly like rent
  // payments do: a charge paid from the deposit is no longer owed.
  chargeCredits: number
  // P0 2026-12-18 BookingMoney split: chargeCash = new money toward
  // charges, depositKept = deposit reclassification (purpose Charge).
  chargeCash: number
  depositKept: number
  // Deposit truth after settlement (2026-12-28 B2): depositHeld is the
  // caution still refundable in hand, depositDue the caution still to
  // collect. Both are 0 once the deposit is settled/disposed; the raw
  // net posted Deposit leg stays in depositPayments for ledger gates.
  depositHeld: number
  depositSettled: boolean
  depositDue: number
  contractDue: number
  cashToCollect: number
  // Wave 2 remainder — 2.7 (Q11 = HT). The VAT on the rent, as a
  // percent and as a major-unit amount, and the VAT-inclusive rent.
  // All three are 0 / equal to rentalTotal when the supplier has VAT
  // off (the default): the outstanding balance is then exactly the
  // pre-2.7 number.
  vatRate: number
  vatAmount: number
  rentalTotalInclVat: number
  outstandingBalance: number
  // Next pass - the exact complement of the outstanding balance: what the
  // client has already paid over the rent + approved charges + VAT. 0 when
  // nothing is overpaid. An early return (or a shortening amendment) below
  // posted payments surfaces here - the ledger is untouched, no refund is
  // implied; any refund goes through the existing reverse path.
  overpaidAmount: number
  dueAt?: Date
  overdue: boolean
}

/**
 * Wave 2 remainder — 2.7. The supplier's effective VAT rate as a
 * percent (0 when VAT is off or the supplier cannot be found). One
 * small query per call site that needs it; callers that already hold
 * the supplier document should use resolveVatRatePercent directly.
 */
export const getSupplierVatRatePercent = async (
  supplierId: mongoose.Types.ObjectId | string | null | undefined,
): Promise<number> => {
  if (!supplierId) {
    return 0
  }
  const supplier = await User.findById(supplierId).select('vatEnabled vatRate').lean()
  return resolveVatRatePercent(supplier)
}

// ---------------------------------------------------------------------
// F6 / W3 P-3 — THE shared outstanding / receivable definition
// (CROSS-4 with F8; the dashboard applies this same definition, it
// does not invent its own — see the note for F8 in F6-REPORT.md).
//
// Before this fix three surfaces disagreed: getContractReceivable
// called any unpaid balance "overdue" (dueAt = completionAt || now);
// the Payments page's overdue table omitted APPROVED charges and used
// rental-end as the due date; the collections summary included charges
// with a per-booking clamp. One definition now governs all three:
//   - outstandingBalance = max(0, rentalTotal + APPROVED charges
//     − posted rent), clamped per booking in minor units. Deposits are
//     held separately and NEVER netted against rent.
//   - dueAt = the completion time when one is given (contract
//     completion), else now for a Completed lifecycle (the rental is
//     done, the money is due), else the rental end (`to`). No due date
//     is known → dueAt is undefined and the balance is not overdue.
//   - overdue = outstandingBalance > 0 AND dueAt has passed.
// The collections summary's `remaining` already used the
// per-booking-clamped, charges-included arithmetic; it is the same
// number summed over the collections universe. The metric dictionary
// (reportController, v2026-11-15.1) records this definition.
// ---------------------------------------------------------------------

export const resolveDueAt = (
  booking: { to?: Date | string | null, lifecycle?: bookcarsTypes.ContractLifecycle | string | null },
  completionAt?: Date,
  now = new Date(),
): Date | undefined => {
  if (completionAt) {
    return completionAt
  }
  if (booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed) {
    return now
  }
  const to = booking.to ? new Date(booking.to) : undefined
  return to && !Number.isNaN(to.getTime()) ? to : undefined
}

export const isOverdue = (outstandingBalance: number, dueAt: Date | undefined, now = new Date()): boolean =>
  outstandingBalance > 0 && !!dueAt && dueAt.getTime() <= now.getTime()

export const getContractReceivable = async (
  booking: Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'> & DepositStateInput & { supplier?: env.Booking['supplier'], status?: bookcarsTypes.BookingStatus | string, car?: env.Booking['car'] },
  completionAt?: Date,
  // R8-32 — the `now` the due date is resolved against. Callers that
  // run a pass over a fixed instant (autoReminders) pass it, so a
  // Completed booking's dueAt (defined as "now") resolves to the
  // pass's instant instead of a few milliseconds after it — without
  // this, isOverdue(dueAt, now) is false by a millisecond race and a
  // Completed-with-balance row is never chased. Default callers keep
  // the old behaviour (resolve against the call instant).
  now = new Date(),
): Promise<ContractReceivable> => {
  const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const exponent = currencyExponent(currency)
  const rentalTotal = Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
  // R15-B5/A1 — a snapshot-less (staff-created) booking carries no
  // depositAmount, so the handover/complete gates read 0 >= 0 and
  // the car left with no deposit held. Fall back to the car's
  // deposit (clamped to the [1,500-5,000] cap, 0 stays 0), the same
  // source legacyDepositCap uses for the collection cap. A real
  // snapshot (numeric rental total or deposit) governs as before —
  // a snapshot deposit of 0 is deposit-free, never overridden by
  // the car. Callers that did not select `car` are threaded by
  // loading it here, only on the snapshot-less path.
  const snapshotRentalTotal = Number(booking.financialSnapshot?.rentalTotal || 0)
  const snapshotDepositAmount = Number(booking.financialSnapshot?.depositAmount || 0)
  const hasFinancialSnapshot = typeof booking.financialSnapshot?.rentalTotal === 'number' || typeof booking.financialSnapshot?.depositAmount === 'number'
  // A quoted snapshot deposit is the contract figure and is
  // respected as-is (the clamp governs quote creation and the
  // ledger collection cap, not a deposit already quoted).
  let refundableDeposit = snapshotDepositAmount
  if (!hasFinancialSnapshot) {
    let carId = booking.car
    if (!carId) {
      const stored = await Booking.findById(booking._id).select('car').lean()
      carId = stored?.car
    }
    if (carId) {
      const car = await Car.findById(carId).select('deposit').lean()
      refundableDeposit = clampDeposit(Number(car?.deposit || 0))
    } else {
      refundableDeposit = 0
    }
  }
  // Wave 2 remainder — 2.7 (Q11 = HT): the rent the customer owes is
  // the HT rental total PLUS the supplier's VAT when VAT is on. A
  // booking without a supplier (legacy callers that select without
  // it) resolves to 0% — the pre-2.7 number.
  const vatRate = await getSupplierVatRatePercent(booking.supplier as mongoose.Types.ObjectId | string | null | undefined)
  const vatMinor = vatAmountMinor(rentalTotal, currency, vatRate)
  const vatAmount = vatMinor / (10 ** exponent)
  const rentalTotalInclVat = Number((rentalTotal + vatAmount).toFixed(exponent))

  const rows = await RentalPayment.aggregate<{
    _id: bookcarsTypes.RentalPaymentPurpose
    total: number
  }>([
    {
      // R8-05 — the posted predicate is shared (see postedStatus.ts):
      // a legacy null-status row is collected money, not still owed.
      $match: {
        booking: new mongoose.Types.ObjectId(booking._id),
        // R3 B5 — only legs in the booking currency (legacy missing/
        // null currency = booking currency); never mix 1:1.
        $and: [{ $or: postedStatusOr }, { $or: [{ currency }, { currency: null }] }],
      },
    },
    {
      $group: {
        _id: {
          $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent],
        },
        total: {
          $sum: {
            $cond: [
              { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
              { $multiply: ['$amount', -1] },
              '$amount',
            ],
          },
        },
      },
    },
  ])

  const postedPayments = Number(
    rows.find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.Rent)?.total || 0,
  )

  const depositPayments = Number(
    rows.find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.Deposit)?.total || 0,
  )

  // Wave 2.4 — posted Charge credits (kept deposit settling approved
  // charges). Signed by direction, like the other purposes.
  const depositKept = Number(
    rows.find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.Charge)?.total || 0,
  )
  const chargeCash = Number(
    rows.find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.ChargeCash)?.total || 0,
  )
  const chargeCredits = depositKept + chargeCash

  const approvedChargeRows = await ContractCharge.aggregate<{ total: number }>([
    { $match: { booking: new mongoose.Types.ObjectId(booking._id), status: bookcarsTypes.ApprovalDecision.Approved, currency } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ])
  const approvedCharges = Number(approvedChargeRows[0]?.total || 0)
  // Wave 2.4 — a charge settled from the kept deposit is paid: the
  // Charge credit comes off the outstanding balance (the deposit
  // itself is still never netted against rent).
  // Wave 2 remainder — 2.7: the rent leg is VAT-inclusive when the
  // supplier has VAT on (vatMinor above); approved charges are
  // staff-decided amounts and carry no VAT here, exactly as the
  // quote/invoice subtotal taxes the rental total only.
  const outstandingMinor = Math.max(
    0,
    toMinorUnits(rentalTotal + approvedCharges, currency) + vatMinor - toMinorUnits(postedPayments, currency) - toMinorUnits(chargeCredits, currency),
  )

  // R11-N10 — a cancelled booking owes nothing: the rental will not
  // happen, so the derived balance must be zero even though the ledger
  // still shows the rent the customer paid (now reversed). Deliberately
  // lifecycle-only, NOT status Void: a voided hold is not a cancelled
  // contract — the sweeper's paid-unconfirmed rows must keep showing
  // the ledger figure (GH-32 pins outstanding 1000 for a Void hold
  // with zero legs). The posted totals above stay truthful (they are
  // facts about the ledger); only the derived balance is zeroed.
  const terminalNoReceivable = booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
  const outstandingBalance = terminalNoReceivable ? 0 : outstandingMinor / (10 ** exponent)
  const overpaidMinor = Math.max(
    0,
    toMinorUnits(postedPayments, currency) + toMinorUnits(chargeCredits, currency)
      - toMinorUnits(rentalTotal + approvedCharges, currency) - vatMinor,
  )
  const overpaidAmount = terminalNoReceivable ? 0 : overpaidMinor / (10 ** exponent)
  // F6 / W3 P-3 — the shared due-date rule (see above): overdue only
  // once the due date has passed. A balance with no known due date is
  // outstanding, never overdue.
  const dueAt = outstandingBalance > 0 ? resolveDueAt(booking, completionAt, now) : undefined
  // B2 — many callers select without the settlement fields; without
  // them a partial keep reads the returned part as still due. Load
  // the terminal deposit record when the caller did not carry it
  // (an explicitly-present field, even null, is trusted as-is).
  let depositState: DepositStateInput = booking
  if (!('depositSettlement' in booking) || !('depositDisposition' in booking)) {
    const stored = await Booking.findById(booking._id)
      .select('lifecycle depositSettlement depositDisposition').lean()
    if (stored) {
      depositState = {
        lifecycle: booking.lifecycle ?? stored.lifecycle,
        depositSettlement: booking.depositSettlement ?? stored.depositSettlement,
        depositDisposition: booking.depositDisposition ?? stored.depositDisposition,
      }
    }
  }
  const depositFigures = deriveDepositFigures({
    ...depositState,
    refundableDeposit,
    depositPayments,
    depositKept,
    exponent,
  })

  return {
    currency,
    rentalTotal: Number(rentalTotal.toFixed(exponent)),
    refundableDeposit: Number(refundableDeposit.toFixed(exponent)),
    approvedCharges: Number(approvedCharges.toFixed(exponent)),
    postedPayments: Number(postedPayments.toFixed(exponent)),
    depositPayments: Number(depositPayments.toFixed(exponent)),
    chargeCredits: Number(chargeCredits.toFixed(exponent)),
    chargeCash: Number(chargeCash.toFixed(exponent)),
    depositKept: Number(depositKept.toFixed(exponent)),
    depositHeld: depositFigures.depositHeld,
    depositSettled: depositFigures.depositSettled,
    depositDue: depositFigures.depositDue,
    contractDue: Number((rentalTotalInclVat + approvedCharges).toFixed(exponent)),
    cashToCollect: Number((outstandingBalance + depositFigures.depositDue).toFixed(exponent)),
    vatRate,
    vatAmount: Number(vatAmount.toFixed(exponent)),
    rentalTotalInclVat,
    outstandingBalance,
    overpaidAmount,
    dueAt,
    overdue: isOverdue(outstandingBalance, dueAt),
  }
}

/** GH-17 — the stored isPayedInFull flag is derived from the ledger, never
 *  from the checkout payment mode. outstandingBalance <= 0 means the rent
 *  (+ approved charges, VAT-inclusive when VAT is on) is fully covered.
 *  The deposit is excluded by design: deposits are held, never netted.
 *  Callers invoke this only AFTER the posting transaction has committed:
 *  getContractReceivable reads outside any session, so calling it inside
 *  a transaction would see the pre-transaction ledger. */
export const syncBookingPaidInFull = async (
  bookingId: mongoose.Types.ObjectId | string,
  dbSession?: mongoose.ClientSession,
): Promise<boolean> => {
  // R4-04 — retry a transient sync failure instead of leaving the
  // stored flag stale on a completed contract. The receivable is
  // computed live from the ledger, so no money figure is wrong — but
  // list filters, badges and queries driven by the stored flag would
  // misread the contract until the next refresh/sync. Three attempts
  // with a 250 ms pause cover a transient read/write error (primary
  // stepdown, brief network loss); a sustained failure still throws
  // and the call sites log it as before. With a caller-supplied
  // session the sync runs once, as before: retrying inside a
  // caller-owned transaction could re-read after an abort.
  const attempts = dbSession ? 1 : 3
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const bookingQuery = Booking.findById(bookingId).select('_id price financialSnapshot to lifecycle supplier isPayedInFull')
      if (dbSession) {
        bookingQuery.session(dbSession)
      }
      const booking = await bookingQuery
      if (!booking) return false
      const receivable = await getContractReceivable(booking as Parameters<typeof getContractReceivable>[0])
      const paidInFull = receivable.outstandingBalance <= 0
      if (booking.isPayedInFull !== paidInFull) {
        booking.isPayedInFull = paidInFull
        await booking.save(dbSession ? { session: dbSession } : undefined)
      }
      return paidInFull
    } catch (err) {
      if (attempt === attempts) throw err
      logger.warn(`[contractReceivable.syncBookingPaidInFull] Booking ${bookingId.toString()} sync attempt ${attempt} failed, retrying`)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  return false
}

/**
 * GA-PAR-04: per-client balances for a set of drivers, computed with
 * EXACTLY the per-booking semantics of getContractReceivable above:
 * outstanding per booking = max(0, rentalTotal + approved charges
 * (same currency only) - posted rent payments (debits negative));
 * the refundable deposit is reported separately and NEVER netted.
 * Void/Cancelled bookings carry no receivable and are excluded.
 * (R6-15) Live pay-later holds ARE included: a Pending hold with
 * expireAt set is a live booking with an outstanding balance, and
 * the query below filters only Void/Cancelled/deleted — the old
 * claim that placeholders are excluded was never implemented here.
 */
export interface ClientBalanceRow extends bookcarsTypes.ClientBalance {
  driver: string
}

export const getClientBalances = async (driverIds: string[]): Promise<Map<string, ClientBalanceRow>> => {
  const result = new Map<string, ClientBalanceRow>()
  const ids = [...new Set(driverIds.filter(Boolean))]
  if (ids.length === 0) {
    return result
  }

  const bookings = await Booking.find({
    driver: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
    status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
    // GA-PAR-22: trashed bookings leave the live balance due (§2.5).
    deletedAt: null,
  }).select('_id driver supplier price financialSnapshot to lifecycle depositSettlement depositDisposition').lean()

  const bookingIds = bookings.map((booking) => booking._id)

  // Wave 2 remainder — 2.7: one VAT-rate lookup per supplier in the
  // set (the rollup must use the same VAT-inclusive rent as
  // getContractReceivable above).
  const supplierIds = [...new Set(bookings.map((booking) => booking.supplier?.toString()).filter(Boolean))]
  const vatRateBySupplier = new Map<string, number>()
  if (supplierIds.length > 0) {
    const suppliers = await User.find({ _id: { $in: supplierIds.map((id) => new mongoose.Types.ObjectId(id)) } })
      .select('vatEnabled vatRate').lean()
    for (const supplier of suppliers) {
      vatRateBySupplier.set(supplier._id.toString(), resolveVatRatePercent(supplier))
    }
  }

  const paymentRows = bookingIds.length > 0 ? await RentalPayment.aggregate<{
    _id: { booking: mongoose.Types.ObjectId, purpose: bookcarsTypes.RentalPaymentPurpose, currency?: string }
    total: number
  }>([
    {
      // R8-05 — shared posted predicate (see postedStatus.ts).
      $match: {
        booking: { $in: bookingIds },
        $or: postedStatusOr,
      },
    },
    {
      $group: {
        _id: {
          booking: '$booking',
          purpose: { $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent] },
          // R3 B5 — currency travels with the leg; a foreign leg on a
          // base booking (legacy) never sums 1:1 into the balance.
          currency: { $ifNull: ['$currency', env.BASE_CURRENCY.toUpperCase()] },
        },
        total: {
          $sum: {
            $cond: [
              { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
              { $multiply: ['$amount', -1] },
              '$amount',
            ],
          },
        },
      },
    },
  ]) : []

  const chargeRows = bookingIds.length > 0 ? await ContractCharge.aggregate<{
    _id: { booking: mongoose.Types.ObjectId, currency: string }
    total: number
  }>([
    { $match: { booking: { $in: bookingIds }, status: bookcarsTypes.ApprovalDecision.Approved } },
    { $group: { _id: { booking: '$booking', currency: '$currency' }, total: { $sum: '$amount' } } },
  ]) : []

  const rentByBooking = new Map<string, number>()
  const depositByBooking = new Map<string, number>()
  // Wave 2.4 — posted Charge credits per booking (kept deposit
  // settling approved charges); they reduce the outstanding balance.
  // B2 — kept (Charge) is also tracked apart from ChargeCash: only
  // the kept leg reduces the caution still held.
  const chargeByBooking = new Map<string, number>()
  const keptByBooking = new Map<string, number>()
  const currencyByBooking = new Map(bookings.map((b) => [b._id.toString(), (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()]))
  for (const row of paymentRows) {
    const key = row._id.booking.toString()
    if ((row._id.currency || env.BASE_CURRENCY).toUpperCase() !== currencyByBooking.get(key)) {
      continue
    }
    if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit) {
      depositByBooking.set(key, Number(row.total || 0))
    } else if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Rent) {
      rentByBooking.set(key, Number(row.total || 0))
    } else if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Charge
      || row._id.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
      chargeByBooking.set(key, Number(chargeByBooking.get(key) || 0) + Number(row.total || 0))
      if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
        keptByBooking.set(key, Number(row.total || 0))
      }
    }
  }
  const chargesByBooking = new Map<string, { currency: string, total: number }[]>()
  for (const row of chargeRows) {
    const key = row._id.booking.toString()
    const list = chargesByBooking.get(key) || []
    list.push({ currency: row._id.currency, total: Number(row.total || 0) })
    chargesByBooking.set(key, list)
  }

  const now = new Date()
  for (const booking of bookings) {
    const driverId = booking.driver.toString()
    const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const exponent = currencyExponent(currency)
    const rentalTotal = Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
    const key = booking._id.toString()
    const approvedCharges = Number(
      (chargesByBooking.get(key) || [])
        .filter((row) => row.currency === currency)
        .reduce((sum, row) => sum + row.total, 0),
    )
    const postedPayments = Number(rentByBooking.get(key) || 0)
    const depositPayments = Number(depositByBooking.get(key) || 0)
    const chargeCredits = Number(chargeByBooking.get(key) || 0)
    // Identical arithmetic to getContractReceivable (minor-unit clamp per booking).
    // Wave 2 remainder — 2.7: the rent leg is VAT-inclusive when the
    // booking's supplier has VAT on.
    const vatMinor = vatAmountMinor(rentalTotal, currency, vatRateBySupplier.get(booking.supplier?.toString() || '') || 0)
    const outstandingMinor = Math.max(
      0,
      toMinorUnits(rentalTotal + approvedCharges, currency) + vatMinor - toMinorUnits(postedPayments, currency) - toMinorUnits(chargeCredits, currency),
    )
    const outstanding = outstandingMinor / (10 ** exponent)
    const overpaidMinor = Math.max(
      0,
      toMinorUnits(postedPayments, currency) + toMinorUnits(chargeCredits, currency)
        - toMinorUnits(rentalTotal + approvedCharges, currency) - vatMinor,
    )
    const overpaid = overpaidMinor / (10 ** exponent)
    // F6 / W3 P-3 — the same shared overdue rule as
    // getContractReceivable above (due = completion, else rental end).
    const dueAt = outstanding > 0
      ? resolveDueAt({ to: booking.to, lifecycle: booking.lifecycle }, undefined, now)
      : undefined
    const isOverdueRow = isOverdue(outstanding, dueAt, now)

    const row = result.get(driverId) || {
      driver: driverId,
      currency: env.BASE_CURRENCY.toUpperCase(),
      outstanding: 0,
      overdue: 0,
      depositHeld: 0,
      bookings: 0,
      overpaid: 0,
      byCurrency: [],
    }
    // R3 B5 — grouped by currency; headline = base currency only
    // (its label), foreign balances live in byCurrency, never 1:1.
    const group = (row.byCurrency || []).find((g) => g.currency === currency)
      || { currency, outstanding: 0, overdue: 0, depositHeld: 0, bookings: 0, overpaid: 0 }
    if (!row.byCurrency?.includes(group)) {
      row.byCurrency = [...(row.byCurrency || []), group]
    }
    group.outstanding = Number((group.outstanding + outstanding).toFixed(exponent))
    group.overpaid = Number((group.overpaid + overpaid).toFixed(exponent))
    if (isOverdueRow) {
      group.overdue = Number((group.overdue + outstanding).toFixed(exponent))
    }
    // B2 + B5 union: held is the shared B2 derivation (settled/
    // disposed/waived read 0, partial keep is income not held),
    // accumulated inside the booking-currency group; the headline
    // row mirrors the base-currency group only.
    const { depositHeld } = deriveDepositFigures({
      lifecycle: booking.lifecycle,
      depositSettlement: booking.depositSettlement,
      depositDisposition: booking.depositDisposition,
      refundableDeposit: Number(booking.financialSnapshot?.depositAmount || 0),
      depositPayments,
      depositKept: Number(keptByBooking.get(key) || 0),
      exponent,
    })
    group.depositHeld = Number((group.depositHeld + depositHeld).toFixed(exponent))
    group.bookings += 1
    if (currency === env.BASE_CURRENCY.toUpperCase()) {
      row.outstanding = group.outstanding
      row.overdue = group.overdue
      row.depositHeld = group.depositHeld
      row.overpaid = group.overpaid
    }
    row.bookings += 1
    result.set(driverId, row)
  }

  return result
}

/**
 * R16 P3-2 — batched getContractReceivable for list surfaces (the
 * WhatsApp staff queue computed one receivable per claim: a payments
 * aggregate + a charges aggregate + a VAT lookup + possibly a car
 * lookup PER ROW). This computes the EXACT same per-booking figures
 * with a constant number of queries: one VAT lookup per supplier set,
 * one car-deposit lookup for the snapshot-less bookings, one payments
 * aggregate and one charges aggregate for the whole set. Duplicate
 * booking ids in the input collapse to one entry in the result map.
 */
export interface ReceivableBookingInput extends DepositStateInput {
  _id: mongoose.Types.ObjectId | string
  price?: number
  financialSnapshot?: env.Booking['financialSnapshot']
  to?: Date | string
  lifecycle?: bookcarsTypes.ContractLifecycle | string
  supplier?: env.Booking['supplier'] | string | { _id?: mongoose.Types.ObjectId | string } | null
  status?: bookcarsTypes.BookingStatus | string
  car?: env.Booking['car'] | string | { _id?: mongoose.Types.ObjectId | string } | null
}

const idString = (value: unknown): string | undefined => {
  if (!value) {
    return undefined
  }
  if (typeof value === 'object' && '_id' in (value as Record<string, unknown>)) {
    return String((value as { _id?: unknown })._id || '') || undefined
  }
  return String(value)
}

export const getContractReceivables = async (
  bookings: ReceivableBookingInput[],
  now = new Date(),
): Promise<Map<string, ContractReceivable>> => {
  const result = new Map<string, ContractReceivable>()
  const unique = new Map<string, ReceivableBookingInput>()
  for (const booking of bookings) {
    if (booking?._id) {
      unique.set(String(booking._id), booking)
    }
  }
  if (unique.size === 0) {
    return result
  }
  const rows = [...unique.values()]
  const bookingIds = rows.map((booking) => new mongoose.Types.ObjectId(booking._id))

  // One VAT-rate lookup for the whole supplier set (same rule as
  // getClientBalances / getSupplierVatRatePercent).
  const supplierIds = [...new Set(rows.map((booking) => idString(booking.supplier)).filter(Boolean))] as string[]
  const vatRateBySupplier = new Map<string, number>()
  if (supplierIds.length > 0) {
    const suppliers = await User.find({ _id: { $in: supplierIds.map((id) => new mongoose.Types.ObjectId(id)) } })
      .select('vatEnabled vatRate').lean()
    for (const supplier of suppliers) {
      vatRateBySupplier.set(supplier._id.toString(), resolveVatRatePercent(supplier))
    }
  }

  // Snapshot-less bookings fall back to the car's clamped deposit
  // (R15-B5/A1 in getContractReceivable); resolve the car ids for
  // those rows only — from the input when present, else one batched
  // booking read — then one batched car read.
  const snapshotless = rows.filter((booking) => {
    const rental = Number(booking.financialSnapshot?.rentalTotal || 0)
    const deposit = Number(booking.financialSnapshot?.depositAmount || 0)
    return !(rental > 0 || deposit > 0)
  })
  const carIdByBooking = new Map<string, string>()
  for (const booking of snapshotless) {
    const carId = idString(booking.car)
    if (carId) {
      carIdByBooking.set(String(booking._id), carId)
    }
  }
  const missingCarBookingIds = snapshotless
    .filter((booking) => !carIdByBooking.has(String(booking._id)))
    .map((booking) => new mongoose.Types.ObjectId(booking._id))
  if (missingCarBookingIds.length > 0) {
    const stored = await Booking.find({ _id: { $in: missingCarBookingIds } }).select('car').lean()
    for (const row of stored) {
      if (row.car) {
        carIdByBooking.set(row._id.toString(), row.car.toString())
      }
    }
  }
  const depositByCar = new Map<string, number>()
  const carIds = [...new Set(carIdByBooking.values())]
  if (carIds.length > 0) {
    const cars = await Car.find({ _id: { $in: carIds.map((id) => new mongoose.Types.ObjectId(id)) } }).select('deposit').lean()
    for (const car of cars) {
      depositByCar.set(car._id.toString(), clampDeposit(Number(car.deposit || 0)))
    }
  }

  // B2 — same settlement threading as getContractReceivable: rows
  // whose caller did not select the terminal deposit record get it
  // in one batched read, so a settled caution never reads as due.
  const depositStateByBooking = new Map<string, DepositStateInput>()
  const missingStateIds = rows
    .filter((booking) => !('depositSettlement' in booking) || !('depositDisposition' in booking))
    .map((booking) => new mongoose.Types.ObjectId(booking._id))
  if (missingStateIds.length > 0) {
    const stored = await Booking.find({ _id: { $in: missingStateIds } })
      .select('lifecycle depositSettlement depositDisposition').lean()
    for (const row of stored) {
      depositStateByBooking.set(row._id.toString(), row)
    }
  }

  const paymentRows = await RentalPayment.aggregate<{
    _id: { booking: mongoose.Types.ObjectId, purpose: bookcarsTypes.RentalPaymentPurpose, currency?: string }
    total: number
  }>([
    {
      $match: {
        booking: { $in: bookingIds },
        $or: postedStatusOr,
      },
    },
    {
      $group: {
        _id: {
          booking: '$booking',
          purpose: { $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent] },
          currency: '$currency',
        },
        total: {
          $sum: {
            $cond: [
              { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
              { $multiply: ['$amount', -1] },
              '$amount',
            ],
          },
        },
      },
    },
  ])
  const totalsByBooking = new Map<string, Partial<Record<bookcarsTypes.RentalPaymentPurpose, number>>>()
  const currencyByBookingId = new Map(rows.map((b) => [String(b._id), (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()]))
  for (const row of paymentRows) {
    const key = row._id.booking.toString()
    // R3 B5 — foreign leg on a booking never sums into its balance.
    if (row._id.currency && row._id.currency.toUpperCase() !== currencyByBookingId.get(key)) continue
    const entry = totalsByBooking.get(key) || {}
    entry[row._id.purpose] = Number(row.total || 0)
    totalsByBooking.set(key, entry)
  }

  const chargeRows = await ContractCharge.aggregate<{
    _id: { booking: mongoose.Types.ObjectId, currency: string }
    total: number
  }>([
    { $match: { booking: { $in: bookingIds }, status: bookcarsTypes.ApprovalDecision.Approved } },
    { $group: { _id: { booking: '$booking', currency: '$currency' }, total: { $sum: '$amount' } } },
  ])
  const chargesByBooking = new Map<string, { currency: string, total: number }[]>()
  for (const row of chargeRows) {
    const key = row._id.booking.toString()
    const list = chargesByBooking.get(key) || []
    list.push({ currency: row._id.currency, total: Number(row.total || 0) })
    chargesByBooking.set(key, list)
  }

  for (const booking of rows) {
    const key = String(booking._id)
    const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const exponent = currencyExponent(currency)
    const rentalTotal = Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
    const snapshotDepositAmount = Number(booking.financialSnapshot?.depositAmount || 0)
    const hasFinancialSnapshot = typeof booking.financialSnapshot?.rentalTotal === 'number' || typeof booking.financialSnapshot?.depositAmount === 'number'
    const refundableDeposit = hasFinancialSnapshot
      ? snapshotDepositAmount
      : (depositByCar.get(carIdByBooking.get(key) || '') || 0)
    const vatRate = vatRateBySupplier.get(idString(booking.supplier) || '') || 0
    const vatMinor = vatAmountMinor(rentalTotal, currency, vatRate)
    const vatAmount = vatMinor / (10 ** exponent)
    const totals = totalsByBooking.get(key) || {}
    const postedPayments = Number(totals[bookcarsTypes.RentalPaymentPurpose.Rent] || 0)
    const depositPayments = Number(totals[bookcarsTypes.RentalPaymentPurpose.Deposit] || 0)
    const depositKept = Number(totals[bookcarsTypes.RentalPaymentPurpose.Charge] || 0)
    const chargeCash = Number(totals[bookcarsTypes.RentalPaymentPurpose.ChargeCash] || 0)
    const chargeCredits = depositKept + chargeCash
    const approvedCharges = Number(
      (chargesByBooking.get(key) || [])
        .filter((row) => row.currency === currency)
        .reduce((sum, row) => sum + row.total, 0),
    )
    const outstandingMinor = Math.max(
      0,
      toMinorUnits(rentalTotal + approvedCharges, currency) + vatMinor - toMinorUnits(postedPayments, currency) - toMinorUnits(chargeCredits, currency),
    )
    const terminalNoReceivable = booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
    const outstandingBalance = terminalNoReceivable ? 0 : outstandingMinor / (10 ** exponent)
    const overpaidMinor = Math.max(
      0,
      toMinorUnits(postedPayments, currency) + toMinorUnits(chargeCredits, currency)
        - toMinorUnits(rentalTotal + approvedCharges, currency) - vatMinor,
    )
    const overpaidAmount = terminalNoReceivable ? 0 : overpaidMinor / (10 ** exponent)
    const dueAt = outstandingBalance > 0 ? resolveDueAt(booking, undefined, now) : undefined
    const storedState = depositStateByBooking.get(key)
    const depositFigures = deriveDepositFigures({
      lifecycle: booking.lifecycle ?? storedState?.lifecycle,
      depositSettlement: booking.depositSettlement ?? storedState?.depositSettlement,
      depositDisposition: booking.depositDisposition ?? storedState?.depositDisposition,
      refundableDeposit,
      depositPayments,
      depositKept,
      exponent,
    })
    result.set(key, {
      currency,
      rentalTotal: Number(rentalTotal.toFixed(exponent)),
      refundableDeposit: Number(refundableDeposit.toFixed(exponent)),
      approvedCharges: Number(approvedCharges.toFixed(exponent)),
      postedPayments: Number(postedPayments.toFixed(exponent)),
      depositPayments: Number(depositPayments.toFixed(exponent)),
      chargeCredits: Number(chargeCredits.toFixed(exponent)),
      chargeCash: Number(chargeCash.toFixed(exponent)),
      depositKept: Number(depositKept.toFixed(exponent)),
      depositHeld: depositFigures.depositHeld,
      depositSettled: depositFigures.depositSettled,
      depositDue: depositFigures.depositDue,
      contractDue: Number((rentalTotal + vatAmount + approvedCharges).toFixed(exponent)),
      cashToCollect: Number((outstandingBalance + depositFigures.depositDue).toFixed(exponent)),
      vatRate,
      vatAmount: Number(vatAmount.toFixed(exponent)),
      rentalTotalInclVat: Number((rentalTotal + vatAmount).toFixed(exponent)),
      outstandingBalance,
      overpaidAmount,
      dueAt,
      overdue: isOverdue(outstandingBalance, dueAt, now),
    })
  }
  return result
}
