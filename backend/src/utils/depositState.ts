import * as bookcarsTypes from ':bookcars-types'

// ---------------------------------------------------------------------
// Deposit held/due truth (2026-12-28, money lane B2).
//
// Settlement returns the caution by reversing/debiting Deposit legs
// and keeps part of it by posting Charge credits, so afterwards the
// net posted Deposit leg equals the KEPT amount. Reading that net as
// "still held" (or refundable - net as "still due") tells staff to
// collect the returned money again and overstates cautions held
// forever. The one derivation every surface must use:
//
//   settled  = a depositSettlement or depositDisposition is recorded
//              (disposition moves no ledger money, so the flag is the
//              only truth there: returned-outside-system / waived)
//   due      = 0 when settled, Completed or Cancelled (the rental is
//              over; a caution is never collected after it), else
//              max(0, refundable - net posted Deposit) as before
//   held     = 0 when settled or Cancelled (cancel refunds/forfeits
//              the caution in the same flow), else
//              max(0, net posted Deposit - Charge credits kept):
//              a manual keep before settlement already applied that
//              part of the caution to a charge, so it is no longer
//              refundable-held. A legacy Completed booking with no
//              settlement record still shows its net-kept as held:
//              that money is still in the drawer awaiting return.
//
// depositPayments (the raw net) is untouched: handover/settlement
// gates and the ledger caps read it, and a held caution is never
// income and never nets unpaid rent.
// ---------------------------------------------------------------------
export interface DepositStateInput {
  lifecycle?: bookcarsTypes.ContractLifecycle | string | null
  depositSettlement?: { recordedAt?: Date | string | null, heldAmount?: number } | null
  depositDisposition?: { kind?: string, recordedAt?: Date | string | null } | null
}

export const isDepositSettled = (booking: DepositStateInput): boolean => Boolean(
  booking.depositSettlement?.recordedAt
  || typeof booking.depositSettlement?.heldAmount === 'number'
  || booking.depositDisposition?.recordedAt
  || booking.depositDisposition?.kind,
)

export const deriveDepositFigures = (input: DepositStateInput & {
  refundableDeposit: number
  depositPayments: number
  depositKept: number
  exponent?: number
}): { depositDue: number, depositHeld: number, depositSettled: boolean } => {
  const exponent = input.exponent ?? 2
  const round = (value: number) => Number(value.toFixed(exponent))
  const depositSettled = isDepositSettled(input)
  const cancelled = input.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
  const completed = input.lifecycle === bookcarsTypes.ContractLifecycle.Completed
  const depositDue = depositSettled || completed || cancelled
    ? 0
    : round(Math.max(0, input.refundableDeposit - input.depositPayments))
  const depositHeld = depositSettled || cancelled
    ? 0
    : round(Math.max(0, input.depositPayments - Math.max(0, input.depositKept)))
  return { depositDue, depositHeld, depositSettled }
}

