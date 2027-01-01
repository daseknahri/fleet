import { createHash } from 'crypto'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import CashMovement from '../models/CashMovement'
import CashSession from '../models/CashSession'
import { findOpenCashSession } from './cashSessionLocation'

/**
 * Full-proc Track B 2026-12-25 — journal truth for money-out paths that
 * are neither rental payments nor maintenance expenses (agent
 * settlements, client-credit refunds). Before this, both debited their
 * own ledger and left the drawer/bank untouched: the cash journal
 * expected balance and the monthly cash flow both missed real money
 * leaving, so counted cash never reconciled.
 *
 * Cash is strict (same rule as expense cash payments): no open cash
 * session in the payment currency = refuse before recording anything.
 * Bank-like methods (wire/card/other) post the Out into the open bank
 * session when one exists; with none open the payment still records
 * (the GH-24 expense rule) and the caller reports journalLinked:false
 * so the gap is visible, never silent. The movement is idempotency-
 * keyed by the caller so a retry never posts a second Out.
 */
/** Supplier-namespaced stored key: the CashMovement unique index is
 * global, so a raw caller key reused by another agency would match
 * that agency's movement and report linked with no Out of its own.
 * Hashing the full key also removes the 200-char truncation collision. */
export const journalOutStoredKey = (supplier: string, idempotencyKey: string): string =>
  `jo:${supplier}:${createHash('sha256').update(idempotencyKey).digest('hex')}`

export class JournalOutError extends Error {
  constructor(public code: 'NO_CASH_SESSION', message: string) {
    super(message)
  }
}

export interface JournalOutInput {
  supplier: mongoose.Types.ObjectId | string
  amount: number
  currency: string
  method: string
  date?: Date
  note: string
  reference?: string
  idempotencyKey: string
  actor?: mongoose.Types.ObjectId | string
  // 25 Dec 2026 (maint money/dup): 'pending' for recorders without
  // ManageCash (Counter credit refund) — the Out is recorded but
  // does not move the drawer until ManageCash confirms it, exactly
  // like a Counter manual movement / Mechanic expense payment.
  status?: 'confirmed' | 'pending'
}

const accountFor = (method: string): bookcarsTypes.CashAccountType => (
  method === bookcarsTypes.RentalPaymentMethod.Cash
    ? bookcarsTypes.CashAccountType.Cash
    : bookcarsTypes.CashAccountType.Bank
)

/** Pre-flight: cash needs an open session before any ledger row is written. */
export const assertJournalOutPossible = async (input: Pick<JournalOutInput, 'supplier' | 'currency' | 'method'>): Promise<void> => {
  if (input.method !== bookcarsTypes.RentalPaymentMethod.Cash) return
  const session = await findOpenCashSession({
    supplier: input.supplier,
    account: bookcarsTypes.CashAccountType.Cash,
    currency: input.currency,
  })
  if (!session) {
    throw new JournalOutError('NO_CASH_SESSION', 'NO_CASH_SESSION: No cash session is open. Open a cash session first, then record this payment so the drawer stays true.')
  }
}

export const postJournalOut = async (input: JournalOutInput): Promise<{ linked: boolean, movementId?: string, status?: 'confirmed' | 'pending' }> => {
  const storedKey = journalOutStoredKey(String(input.supplier), input.idempotencyKey)
  // Legacy rows (pre-namespacing) still match, but only within the
  // same supplier - never another agency's movement.
  const existing = await CashMovement.findOne({
    $or: [{ idempotencyKey: storedKey }, { idempotencyKey: input.idempotencyKey, supplier: input.supplier }],
  }).select('_id status').lean()
  if (existing) return { linked: true, movementId: existing._id.toString(), status: existing.status === 'pending' ? 'pending' : 'confirmed' }
  const account = accountFor(input.method)
  // GA #9 slice 3 - legacy/single drawer only; ambiguous branch
  // drawers refuse (cash) instead of guessing a branch.
  const session = await findOpenCashSession({
    supplier: input.supplier,
    account,
    currency: input.currency,
  })
  if (!session) {
    if (account === bookcarsTypes.CashAccountType.Cash) {
      throw new JournalOutError('NO_CASH_SESSION', 'NO_CASH_SESSION: No cash session is open. Open a cash session first, then record this payment so the drawer stays true.')
    }
    return { linked: false }
  }
  try {
    const movement = await CashMovement.create({
      supplier: input.supplier,
      session: session._id,
      account: session.account,
      currency: session.currency,
      date: input.date || new Date(),
      direction: bookcarsTypes.CashMovementDirection.Out,
      amount: input.amount,
      source: bookcarsTypes.CashMovementSource.Adjustment,
      status: input.status || 'confirmed',
      idempotencyKey: storedKey,
      reference: input.reference,
      note: input.note.slice(0, 1000),
      actor: input.actor,
    })
    return { linked: true, movementId: movement._id.toString(), status: input.status || 'confirmed' }
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      const raced = await CashMovement.findOne({
        $or: [{ idempotencyKey: storedKey }, { idempotencyKey: input.idempotencyKey, supplier: input.supplier }],
      }).select('_id status').lean()
      if (raced) return { linked: true, movementId: raced._id.toString(), status: raced.status === 'pending' ? 'pending' : 'confirmed' }
    }
    throw err
  }
}
