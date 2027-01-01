import * as bookcarsTypes from ':bookcars-types'
import type { ContractReceivable } from './contractReceivable'
import { commissionForBooking } from './agentCommission'

/**
 * Contract-card money strip (1 Jan 2027, laneB \u00a72) \u2014 the ONE
 * builder for the list read-model. Pure: it only reshapes the batched
 * contractReceivable figures getBookings already computed for the
 * page (no extra query, no N+1) plus the apporteur commission
 * derivation (agentCommission, payable-on-collected). The ledger
 * stays the source; nothing here is stored.
 *
 * paid = net posted Rent legs + charge credits, so the strip always
 * reconciles: paid + remaining - overpaid = contractTotal (rental +
 * VAT + APPROVED charges). Deposit liability is never in paid/total;
 * cautionHeld is the still-held deposit only.
 *
 * Cancelled / void / trashed rows keep paid/total/caution truth but
 * remaining and overpaid read 0: Recovery owns collectable truth and
 * a dead contract must never present a collectable restant.
 * Commission follows the agentCommission counted set (void/trashed
 * excluded; cancelled collapses to the kept-money payable figure)
 * and is omitted entirely when no apporteur snapshot exists \u2014
 * never a "\u22120" segment.
 */
export interface MoneySummaryBooking {
  _id: unknown
  status?: string
  lifecycle?: string
  deletedAt?: Date | string | null
  from?: Date | string
  to?: Date | string
  price?: number
  financialSnapshot?: { rentalTotal?: number, baseCurrency?: string }
  agent?: { mode?: bookcarsTypes.CommissionMode, value?: number, amount?: number }
  cancellationRecord?: { forfeitedAmount?: number }
}

const round2 = (value: number) => {
  const rounded = Number(value.toFixed(2))
  return rounded === 0 ? 0 : rounded
}

export const buildBookingMoneySummary = (
  booking: MoneySummaryBooking,
  receivable: ContractReceivable,
): bookcarsTypes.BookingMoneySummary | undefined => {
  const contractTotal = round2(receivable.contractDue)
  const paid = round2(receivable.postedPayments + receivable.chargeCredits)
  const cautionHeld = round2(Math.max(0, receivable.depositHeld))
  const dead = booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Void
    || !!booking.deletedAt
  const remaining = dead ? 0 : round2(receivable.outstandingBalance)
  const overpaid = dead ? 0 : round2(receivable.overpaidAmount)

  let commissionAccrued: number | undefined
  let commissionPayable: number | undefined
  const counted = !booking.deletedAt
    && booking.status !== bookcarsTypes.BookingStatus.Void
  if (counted && booking.agent && (booking.agent.amount || booking.agent.value)) {
    const commission = commissionForBooking(
      booking as Parameters<typeof commissionForBooking>[0],
      receivable.postedPayments,
      receivable.vatRate,
    )
    if (commission.accrued > 0.005 || commission.payable > 0.005) {
      commissionAccrued = round2(commission.accrued)
      commissionPayable = round2(commission.payable)
    }
  }

  if (contractTotal <= 0.005 && paid <= 0.005 && cautionHeld <= 0.005
    && commissionAccrued === undefined) {
    return undefined
  }

  return {
    currency: receivable.currency,
    contractTotal,
    paid,
    remaining,
    overpaid,
    cautionHeld,
    ...(commissionAccrued !== undefined ? { commissionAccrued, commissionPayable } : {}),
  }
}
