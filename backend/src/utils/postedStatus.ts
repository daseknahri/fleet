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

export const postedMatch = (bookingId: mongoose.Types.ObjectId) => ({
  booking: bookingId,
  $or: postedStatusOr,
})
