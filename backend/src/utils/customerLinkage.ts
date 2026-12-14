import mongoose from 'mongoose'
import Booking from '../models/Booking'
import User from '../models/User'
import * as bookcarsTypes from ':bookcars-types'

/**
 * R18 — idempotent customer-linkage backfill.
 *
 * A platform customer (type User, supplier unset) who has bookings is
 * linked to the agency of their EARLIEST booking. Existing links are
 * never overwritten: the model holds a single supplier per customer,
 * so a customer of several agencies stays linked to the first one and
 * the other agencies reach them through booking-linked reads
 * (getUsers / getClientBalance). Safe to re-run: only unset links are
 * written, each with a conditional update.
 */
export const backfillCustomerSupplierLinks = async (): Promise<{ scanned: number, linked: number }> => {
  const unlinked = await User.find({
    type: bookcarsTypes.UserType.User,
    $or: [{ supplier: { $exists: false } }, { supplier: null }],
  }).select('_id').lean()
  let linked = 0
  for (const customer of unlinked) {
    const earliest = await Booking.findOne({ driver: customer._id })
      .sort({ createdAt: 1, _id: 1 })
      .select('supplier')
      .lean()
    if (!earliest?.supplier) continue
    const result = await User.updateOne(
      { _id: customer._id, $or: [{ supplier: { $exists: false } }, { supplier: null }] },
      { $set: { supplier: earliest.supplier } },
    )
    if (result.modifiedCount > 0) linked += 1
  }
  return { scanned: unlinked.length, linked }
}

export const isValidObjectId = (value: unknown): value is string => (
  typeof value === 'string' && mongoose.isValidObjectId(value)
)
