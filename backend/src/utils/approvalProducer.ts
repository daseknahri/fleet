import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Approval from '../models/Approval'
import * as env from '../config/env.config'
import * as logger from './logger'
import * as mailHelper from './mailHelper'
import { createInAppNotification, resolveReminderRecipients } from './reminderNotify'
import { ApprovalReasonCode, ApprovalReasonParams, isApprovalReasonCode, sanitizeApprovalReasonParams } from './approvalPolicy'
import { approvalCreatedNotification, escapeApprovalNotificationHtml } from './approvalNotification'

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
 * mailHelper.sendMail, recipients via resolveReminderRecipients (the same
 * resolution the reminder fanout uses; Group A PAY-03 used the same shape
 * for dispute staff notifications). Best-effort: a notify failure must
 * never fail the producer. Called only on CREATE — an idempotent return
 * of an existing pending request notifies nobody, or the deciders would
 * be spammed on every retry. R23: subject/body render per recipient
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
    const recipients = await resolveReminderRecipients(approval.supplier.toString())
    for (const recipient of recipients) {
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
            html: `<p>${escapeApprovalNotificationHtml(body)}</p><p><a href="${env.ADMIN_HOST}/approbations">${openLabel}</a></p>`,
          })
        } catch (err) {
          logger.error('[approvalProducer] Approval request email failed', err)
        }
      }
    }
  } catch (err) {
    logger.error('[approvalProducer] Could not resolve approval request recipients', err)
  }
}

/**
 * Idempotent producer: returns the existing pending request for the same
 * supplier + subject + subjectType instead of creating a duplicate (the
 * manual create endpoint keeps its 409 contract; producers never fail a
 * domain flow just because a request is already open).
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
    return existing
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
    // R13-ADM-04 — notify only on CREATE (see notifyApprovalCreated).
    await notifyApprovalCreated(created)
    return created
  } catch (err) {
    // Unique partial index on pending supplier+subject+subjectType: a
    // concurrent producer won the race; return its record.
    if ((err as { code?: number })?.code === 11000) {
      const winner = await Approval.findOne(query)
      if (winner) {
        return winner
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
  const approval = await Approval.findOne({
    supplier: input.supplier,
    subjectType: input.subjectType,
    subject: input.subject,
    status: input.recoverRejected
      ? { $in: [bookcarsTypes.ApprovalDecision.Pending, bookcarsTypes.ApprovalDecision.Rejected] }
      : bookcarsTypes.ApprovalDecision.Pending,
  }).sort({ createdAt: -1 })
  if (!approval) {
    return null
  }
  approval.status = input.status
  approval.decidedBy = input.decidedBy
    ? new mongoose.Types.ObjectId(input.decidedBy)
    : undefined
  approval.decidedAt = new Date()
  // R13-ADM-03 — the decision note goes to decisionReason; `reason`
  // keeps the requester's justification forever.
  approval.decisionReason = (input.reason || '').trim() || undefined
  if (isApprovalReasonCode(input.reasonCode)) {
    approval.decisionReasonCode = input.reasonCode
    approval.decisionReasonParams = sanitizeApprovalReasonParams(input.reasonParams)
  } else {
    approval.decisionReasonCode = undefined
    approval.decisionReasonParams = undefined
  }
  await approval.save()
  return approval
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
