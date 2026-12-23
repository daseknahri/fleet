/**
 * Reservation closing money model (2026-12-23, user core redesign).
 *
 * One truthful equation for closing a reservation, shared by the
 * deposit-settlement posting and the tests (the admin UI mirrors it):
 *
 *   totalDue        = actualRent (sortie/retour, early return already
 *                     repriced) + APPROVED charges only
 *                     (late / fuel / extra-km / wash / damage).
 *                     Pending charges block completion until decided;
 *                     rejected charges are excluded and never block.
 *   damage share    = the approved damage charge itself is already the
 *                     client share: recordDamage caps it at the
 *                     franchise (damageLiability in ownerControls),
 *                     excluded damage stays the full devis. This model
 *                     never re-caps an approved charge silently.
 *   keptFromDeposit = min(depositHeld,
 *                         max(0, approvedCharges - chargeCashPaid
 *                                - rentOverpayOffset))
 *                     The agency can NEVER keep more than the deposit
 *                     actually held. Before this model the kept amount
 *                     had to equal ALL approved charges, so damage
 *                     above the deposit made kept+returned=held
 *                     impossible and completion was bricked.
 *   depositReturned = depositHeld - keptFromDeposit (always >= 0)
 *   collectMore     = max(0, totalDue - paidRent - chargeCashPaid
 *                            - keptFromDeposit)
 *                     What the client still owes beyond the deposit:
 *                     collect it (record payment) before completing,
 *                     or complete with a recorded receivable reason
 *                     (closeWithBalance) - it stays owed either way.
 *   overpaid        = max(0, paidRent + chargeCashPaid
 *                            + keptFromDeposit - totalDue)
 *                     Rent overpayment (early return) first offsets
 *                     approved charges (rentOverpayOffset above); only
 *                     the net remainder is refund / credit / keep
 *                     with a reason.
 *
 * Deposit is security for charges/damage; it is never netted against
 * unpaid rent here (ledger rule) - unpaid rent shows in collectMore
 * and the remaining deposit is still returned.
 */
export interface ReservationMoneyInput {
  /** Actual rent for the real sortie/retour period (VAT-inclusive). */
  actualRent: number
  /** Sum of APPROVED charges only (pending/rejected excluded). */
  approvedCharges: number
  /** Posted rent payments. */
  paidRent: number
  /** New money already paid toward charges (ChargeCash purpose). */
  chargeCashPaid?: number
  /** Deposit actually held (posted Deposit net). 0 = no deposit. */
  depositHeld: number
}

export interface ReservationMoney {
  totalDue: number
  rentOverpayOffset: number
  keptFromDeposit: number
  depositReturned: number
  collectMore: number
  overpaid: number
}

const round2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100
const nonNeg = (n: number | undefined) => Math.max(0, round2(Number(n || 0)))

export const computeReservationMoney = (input: ReservationMoneyInput): ReservationMoney => {
  const actualRent = nonNeg(input.actualRent)
  const approvedCharges = nonNeg(input.approvedCharges)
  const paidRent = nonNeg(input.paidRent)
  const chargeCashPaid = nonNeg(input.chargeCashPaid)
  const depositHeld = nonNeg(input.depositHeld)

  const totalDue = round2(actualRent + approvedCharges)
  const rentOverpayOffset = round2(Math.min(
    approvedCharges,
    Math.max(0, paidRent - actualRent),
  ))
  const keptFromDeposit = round2(Math.min(
    depositHeld,
    Math.max(0, approvedCharges - chargeCashPaid - rentOverpayOffset),
  ))
  const depositReturned = round2(depositHeld - keptFromDeposit)
  const collectMore = round2(Math.max(
    0,
    totalDue - paidRent - chargeCashPaid - keptFromDeposit,
  ))
  const overpaid = round2(Math.max(
    0,
    paidRent + chargeCashPaid + keptFromDeposit - totalDue,
  ))
  return { totalDue, rentOverpayOffset, keptFromDeposit, depositReturned, collectMore, overpaid }
}
