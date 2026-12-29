import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'

/**
 * R26 (residuals #1) - the ONE invoice-void snapshot.
 *
 * Every void path (manual void, approval-rejected auto-void in
 * settleApprovalDomain, single draft void, bulk draft sweeper)
 * must clear the live paid state the same way AND keep the
 * cleared payment links in `voidedPayments`: that provenance is
 * what stops a successor invoice's recompute from re-claiming
 * this invoice's charge legs as paid a second time
 * (invoicePayment.claimChargeLegs). The settle path used to
 * clear `payments` without the stamp, recreating the pre-R24
 * re-claim hole on every approval rejection; the draft paths
 * stamped nothing at all. One builder, used by all four paths,
 * so the snapshot set cannot drift again.
 */
export interface VoidInvoiceSource {
  paidAmount?: number | null
  paymentStatus?: 'unpaid' | 'partial' | 'paid' | null
  payments?: mongoose.Types.ObjectId[] | null
}

export interface VoidInvoiceOptions {
  by?: mongoose.Types.ObjectId | string | null
  reason: string
  at?: Date
}

/** $set payload for a single loaded invoice document. */
export const voidInvoiceSet = (invoice: VoidInvoiceSource, opts: VoidInvoiceOptions) => ({
  voidedPaidAmount: invoice.paidAmount || 0,
  voidedPaymentStatus: invoice.paymentStatus || 'unpaid' as const,
  // R24 (gap-hunt #7): keep the cleared links as provenance so a
  // successor invoice cannot silently re-claim this invoice's
  // charge legs as paid (see invoicePayment.ts).
  voidedPayments: [...(invoice.payments || [])],
  paidAmount: 0,
  paymentStatus: 'unpaid' as const,
  payments: [] as mongoose.Types.ObjectId[],
  status: bookcarsTypes.InvoiceStatus.Voided,
  voidedAt: opts.at || new Date(),
  ...(opts.by ? { voidedBy: new mongoose.Types.ObjectId(opts.by) } : {}),
  voidReason: opts.reason,
})

/**
 * Aggregation-pipeline twin of voidInvoiceSet for updateMany:
 * each row snapshots its own current paid state atomically at
 * update time, so the bulk draft sweeper cannot stamp a stale
 * read over a payment linked between load and write.
 */
export const voidInvoicePipeline = (opts: VoidInvoiceOptions) => [{
  $set: {
    voidedPaidAmount: { $ifNull: ['$paidAmount', 0] },
    voidedPaymentStatus: { $ifNull: ['$paymentStatus', 'unpaid'] },
    voidedPayments: { $ifNull: ['$payments', []] },
    paidAmount: 0,
    paymentStatus: 'unpaid',
    payments: [] as mongoose.Types.ObjectId[],
    status: bookcarsTypes.InvoiceStatus.Voided,
    voidedAt: opts.at || new Date(),
    ...(opts.by ? { voidedBy: new mongoose.Types.ObjectId(opts.by) } : {}),
    voidReason: opts.reason,
  },
}]
