import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'

// R8-05 — ONE posted-status predicate for every consumer of RentalPayment
// rows. R7-22 fixed only the recorded-purpose totals: the cap counted a
// legacy null-status row as collected while the receivable, collections,
// journal and settlement walk all matched `status: Posted` only, so the
// same row was simultaneously collected and still owed — and a null-status
// deposit row bricked complete() forever (held vs walk disagreed).
// Every read of "posted" money now shares this fragment: Posted, or a
// legacy row with no status, or a legacy row with status explicitly null
// (`{ status: null }` matches both null and missing in Mongo).
export const postedStatusOr = [
  { status: bookcarsTypes.RentalPaymentStatus.Posted },
  { status: { $exists: false } },
  { status: null },
]

// In-memory twin of postedStatusOr for a loaded document: Posted, or a
// legacy row with missing/null status. Link endpoints must use this, not
// `status === Posted`, or a legacy row the journal lists as unlinked can
// never be linked (409 on every tap, 22 Dec 2026).
export const isPostedStatus = (status?: string | null): boolean => !status
  || status === bookcarsTypes.RentalPaymentStatus.Posted

export const postedMatch = (bookingId: mongoose.Types.ObjectId) => ({
  booking: bookingId,
  $or: postedStatusOr,
})
