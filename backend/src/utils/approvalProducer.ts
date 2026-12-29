import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Approval from '../models/Approval'
import * as env from '../config/env.config'
import * as logger from './logger'
import * as mailHelper from './mailHelper'
import { createInAppNotification, resolveOwnerManagerRecipients } from './reminderNotify'
import { ApprovalReasonCode, ApprovalReasonParams, isApprovalReasonCode, sanitizeApprovalReasonParams } from './approvalPolicy'
import { approvalCreatedNotification, escapeApprovalNotificationHtml } from './approvalNotification'
import { notifyRecipients } from './notifyPool'
import { emailParagraphAttrs, escapeHtml } from './emailHtml'

/**
 * Approvals producer wiring (GA-P1-APPROVALS-PRODUCER-02).
 *
 * The policy itself lives in ./approvalPolicy (owner-approved
 * defaults 2026-11-17 + Decision Pack GA-P10-DECISIONS-01 section 1):
 * triggers refund / discount / price override / manual charge above
 * 10,000 MAD, approver Owner + Manager, blocking. Self-approval:
 * owner yes (audited, solo agency has no second person), manager
 * and platform admin no - see approvalPolicy 1.4 (2026-12-22).
 * This module is the producer that opens queue requests for the
 * invoice-issued and contract-charge-created triggers; the rental
 * payment (refund) and booking (price override) triggers wire in
 * through the same approvalRequiredFor / produceApprovalRequest.
 */

export { APPROVAL_THRESHOLD_MAD as APPROVAL_THRESHOLD, APPROVAL_CURRENCY, approvalRequiredFor, toMad } from './approvalPolicy'

export interface ProduceApprovalInput {
  supplier: mongoose.Types.ObjectId | string
  subjectType: string
  subject: string
  amount: number
  currency?: string
  requestedBy?: mongoose.Types.ObjectId | string
  reason?: string
  // R21 - structured system reason (see approvalPolicy). Unknown
  // codes / malformed params are dropped, never thrown.
  reasonCode?: ApprovalReasonCode
  reasonParams?: ApprovalReasonParams
}

/**
 * R13-ADM-04 — notify the supplier's Owner/Manager staff that an approval
 * request was created. In-app via createInAppNotification + email via
 * mailHelper.sendMail. R24 (gap-hunt #1): recipients resolve via
 * resolveOwnerManagerRecipients - the reminder fan-out resolution used
 * before never read the membership role, so the amount + reason leaked
 * to mechanic/counter/read-only staff. Best-effort: a notify failure
 * must never fail the producer. Called on CREATE and on an amount
 * change to an existing pending request (R24 stale-amount refresh);
 * an unchanged idempotent return notifies nobody, or the deciders
 * would be spammed on every retry. R23: subject/body render per recipient
 * from reasonCode + recipient.language (approvalNotification); the
 * stored English audit prose is unchanged and remains the fallback
 * for manual/legacy rows.
 */
export const notifyApprovalCreated = async (approval: {
  _id: mongoose.Types.ObjectId | string
  supplier: mongoose.Types.ObjectId | string
  subjectType: string
  amount?: number | null
  currency?: string | null
  reason?: string | null
  // R23 - structured reason so each recipient is notified in their
  // own language (see approvalNotification); absent on manual rows,
  // whose prose is quoted as-is.
  reasonCode?: string | null
  reasonParams?: ApprovalReasonParams | Record<string, unknown> | null
}): Promise<void> => {
  try {
    const recipients = await resolveOwnerManagerRecipients(approval.supplier.toString())
    // R26: bounded-concurrency pool - a dead SMTP server stalls the
    // domain request ~30s x ceil(n/cap), not 30s x recipients.
    // Recipient set (Owner+Manager) and per-recipient in-app+email
    // pairing unchanged; failures stay per-recipient logged.
    await notifyRecipients(recipients, async (recipient) => {
      const { subject, body, openLabel } = approvalCreatedNotification(approval, recipient.language, env.BASE_CURRENCY)
      try {
        await createInAppNotification(recipient._id, `${subject} — ${body}`, {
          subjectType: 'approval',
          subjectId: approval._id.toString(),
        })
      } catch (err) {
        logger.error('[approvalProducer] Approval request notification failed', err)
      }
      if (recipient.email) {
        try {
          await mailHelper.sendMail({
            from: env.SMTP_FROM,
            to: recipient.email,
            subject,
            html: `<p ${emailParagraphAttrs(recipient.language)}>${escapeApprovalNotificationHtml(body)}</p><p ${emailParagraphAttrs(recipient.language)}><a href="${escapeHtml(env.ADMIN_HOST)}/approbations">${escapeHtml(openLabel)}</a></p>`,
          })
        } catch (err) {
          logger.error('[approvalProducer] Approval request email failed', err)
        }
      }
    })
  } catch (err) {
    logger.error('[approvalProducer] Could not resolve approval request recipients', err)
  }
}

/**
 * R24 (gap-hunt #6) - refresh an existing pending request when the
 * gated facts moved since it was opened. The old idempotent return
 * handed deciders the STALE amount/reason (charge edited, refund
 * topped up, invoice total changed) and nobody was re-notified.
 * Now: a changed amount/currency/reason/reasonCode updates the
 * pending row in place (conditional on it still being Pending, so a
 * concurrent decide wins) and an amount/currency change re-notifies
 * the Owner/Manager deciders with the new figures. An unchanged
 * re-produce returns the row untouched and notifies nobody (the
 * anti-spam contract). Returns null when the row was decided between
 * the read and the refresh - the caller then opens a fresh request
 * for the new gated action instead of resurrecting the decided one.
 */
const refreshPendingApproval = async (
  existing: { _id: mongoose.Types.ObjectId, amount?: number | null, currency?: string | null, reason?: string | null, reasonCode?: string | null, reasonParams?: unknown },
  input: ProduceApprovalInput,
) => {
  const nextCurrency = input.currency || undefined
  const nextReason = input.reason || undefined
  const nextReasonCode = isApprovalReasonCode(input.reasonCode) ? input.reasonCode : undefined
  const nextReasonParams = nextReasonCode ? sanitizeApprovalReasonParams(input.reasonParams) : undefined
  const amountChanged = (existing.amount ?? undefined) !== input.amount
    || (existing.currency || undefined) !== nextCurrency
  const reasonChanged = (existing.reason || undefined) !== nextReason
    || (existing.reasonCode || undefined) !== nextReasonCode
    || JSON.stringify(existing.reasonParams ?? null) !== JSON.stringify(nextReasonParams ?? null)
  if (!amountChanged && !reasonChanged) {
    return existing
  }
  const $set: Record<string, unknown> = { amount: input.amount }
  const $unset: Record<string, ''> = {}
  if (nextCurrency) {
    $set.currency = nextCurrency
  } else {
    $unset.currency = ''
  }
  if (nextReason) {
    $set.reason = nextReason
  } else {
    $unset.reason = ''
  }
  if (nextReasonCode) {
    $set.reasonCode = nextReasonCode
    $set.reasonParams = nextReasonParams
  } else {
    $unset.reasonCode = ''
    $unset.reasonParams = ''
  }
  if (input.requestedBy) {
    $set.requestedBy = new mongoose.Types.ObjectId(input.requestedBy.toString())
  }
  const updated = await Approval.findOneAndUpdate(
    { _id: existing._id, status: bookcarsTypes.ApprovalDecision.Pending },
    { $set, ...(Object.keys($unset).length > 0 ? { $unset } : {}) },
    { new: true },
  )
  if (!updated) {
    return null
  }
  if (amountChanged) {
    await notifyApprovalCreated(updated)
  }
  return updated
}

/**
 * Idempotent producer: returns the existing pending request for the same
 * supplier + subject + subjectType instead of creating a duplicate (the
 * manual create endpoint keeps its 409 contract; producers never fail a
 * domain flow just because a request is already open). R24: the existing
 * row is refreshed first when the amount/reason moved (see
 * refreshPendingApproval) - idempotent must not mean stale.
 */
export const produceApprovalRequest = async (input: ProduceApprovalInput) => {
  const query = {
    supplier: input.supplier,
    subject: input.subject,
    subjectType: input.subjectType,
    status: bookcarsTypes.ApprovalDecision.Pending,
  }
  const existing = await Approval.findOne(query)
  if (existing) {
    const refreshed = await refreshPendingApproval(existing, input)
    if (refreshed) {
      return refreshed
    }
    // Decided between the read and the refresh: fall through and open
    // a fresh request for this gated action.
  }
  try {
    const created = await Approval.create({
      supplier: input.supplier,
      subject: input.subject,
      subjectType: input.subjectType,
      amount: input.amount,
      currency: input.currency || undefined,
      status: bookcarsTypes.ApprovalDecision.Pending,
      requestedBy: input.requestedBy,
      reason: input.reason,
      ...(isApprovalReasonCode(input.reasonCode)
        ? { reasonCode: input.reasonCode, reasonParams: sanitizeApprovalReasonParams(input.reasonParams) }
        : {}),
    })
    // R13-ADM-04 — notify on CREATE (see notifyApprovalCreated).
    await notifyApprovalCreated(created)
    return created
  } catch (err) {
    // Unique partial index on pending supplier+subject+subjectType: a
    // concurrent producer won the race; return its record, refreshed
    // to this call's amount/reason if they moved (R24).
    if ((err as { code?: number })?.code === 11000) {
      const winner = await Approval.findOne(query)
      if (winner) {
        const refreshed = await refreshPendingApproval(winner, input)
        if (refreshed) {
          return refreshed
        }
      }
    }
    throw err
  }
}

/** Latest queue record for a domain object, whatever its state. */
export const findLatestApproval = async (
  supplier: mongoose.Types.ObjectId | string,
  subjectType: string,
  subject: string,
) => Approval.findOne({ supplier, subjectType, subject }).sort({ createdAt: -1 })

/**
 * Mirror a decision taken in a domain workflow (contract charges) onto
 * the linked pending queue record, so the Approval record stays the
 * single source of truth (decision 1.6).
 */
export const mirrorApprovalDecision = async (input: {
  supplier: mongoose.Types.ObjectId | string
  subjectType: string
  subject: string
  status: bookcarsTypes.ApprovalDecision
  decidedBy?: mongoose.Types.ObjectId | string
  reason?: string
  // R21 - structured system decision reason; absent clears any
  // stale code from a previous decision on the same row.
  reasonCode?: ApprovalReasonCode
  reasonParams?: ApprovalReasonParams
  // 2026-12-23: a rejected charge recovered to Approved mirrors onto
  // its rejected queue record too, so queue and charge never diverge.
  recoverRejected?: boolean
}) => {
  // R24 (gap-hunt #6) - atomic conditional claim, the same shape the
  // queue decide uses. The old find-then-save had no status guard in
  // the write, so a concurrent queue decide + domain mirror could
  // overwrite each other; now exactly one wins and the loser gets
  // null. R13-ADM-03 preserved: the decision note goes to
  // decisionReason; `reason` keeps the requester's justification.
  const $set: Record<string, unknown> = {
    status: input.status,
    decidedAt: new Date(),
  }
  const $unset: Record<string, ''> = {}
  if (input.decidedBy) {
    $set.decidedBy = new mongoose.Types.ObjectId(input.decidedBy)
  } else {
    $unset.decidedBy = ''
  }
  const decisionReason = (input.reason || '').trim()
  if (decisionReason) {
    $set.decisionReason = decisionReason
  } else {
    $unset.decisionReason = ''
  }
  if (isApprovalReasonCode(input.reasonCode)) {
    $set.decisionReasonCode = input.reasonCode
    $set.decisionReasonParams = sanitizeApprovalReasonParams(input.reasonParams)
  } else {
    // Absent code clears any stale code from a previous decision.
    $unset.decisionReasonCode = ''
    $unset.decisionReasonParams = ''
  }
  return Approval.findOneAndUpdate(
    {
      supplier: input.supplier,
      subjectType: input.subjectType,
      subject: input.subject,
      status: input.recoverRejected
        ? { $in: [bookcarsTypes.ApprovalDecision.Pending, bookcarsTypes.ApprovalDecision.Rejected] }
        : bookcarsTypes.ApprovalDecision.Pending,
    },
    { $set, ...(Object.keys($unset).length > 0 ? { $unset } : {}) },
    { new: true, sort: { createdAt: -1 } },
  )
}

/**
 * R16 P3-6 — consume an approval: the gated action it authorised has
 * happened, so the approval is single-use. Conditional on the
 * approval still being Approved and unconsumed; returns true when
 * this call consumed it. A gate must refuse a consumed approval
 * (findLatestApproval callers check `consumedAt`).
 */
export const consumeApproval = async (
  approvalId: mongoose.Types.ObjectId | string,
  consumedBy?: mongoose.Types.ObjectId | string,
  consumptionRef?: string,
): Promise<boolean> => {
  const consumed = await Approval.findOneAndUpdate(
    {
      _id: approvalId,
      status: bookcarsTypes.ApprovalDecision.Approved,
      consumedAt: { $exists: false },
    },
    {
      $set: {
        consumedAt: new Date(),
        ...(consumedBy ? { consumedBy: new mongoose.Types.ObjectId(consumedBy.toString()) } : {}),
        ...(consumptionRef ? { consumptionRef } : {}),
      },
    },
    { new: true },
  )
  return !!consumed
}
