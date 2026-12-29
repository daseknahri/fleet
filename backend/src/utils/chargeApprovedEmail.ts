import * as bookcarsTypes from ':bookcars-types'
import Car from '../models/Car'
import User from '../models/User'
import { emailCustomer } from './autoReminders'

/**
 * R10-C03 - an approved charge reaches the driver by email (amount,
 * reason, booking): the approval used to be silent. One email per
 * charge (dedupe key), so a replayed decide cannot double-mail.
 *
 * R7 (2026-12-29) - shared by every approval path. The email used to
 * live only in decideCharge, so an Owner/Manager charge auto-approved
 * at creation (2026-12-23 ruling) and a charge approved in the
 * /approbations queue never emailed the driver at all. All three
 * paths call this; the dedupe key keeps it to one email per charge.
 * Best-effort at the call sites: the decision itself already succeeded.
 */
export interface ChargeApprovedBooking {
  _id: unknown
  supplier: unknown
  driver?: unknown
  car?: unknown
  reference?: string | null
}

export interface ChargeApprovedCharge {
  _id: unknown
  amount: number
  currency: string
  reason: string
  type: string
}

export const emailChargeApproved = async (
  booking: ChargeApprovedBooking,
  charge: ChargeApprovedCharge,
): Promise<void> => {
  const owner = await User.findById(booking.supplier)
  const driver = booking.driver ? await User.findById(booking.driver) : null
  const car = booking.car
    ? await Car.findById(booking.car).select('name licensePlate').lean()
    : null
  await emailCustomer(String(booking.supplier), owner || undefined, driver, {
    templateKey: 'auto.chargeApproved' as bookcarsTypes.NotificationTemplateKey,
    kind: 'chargeApproved',
    subjectType: 'booking',
    subjectId: String(booking._id),
    dedupeKey: `charge-approved:${charge._id}`,
    vars: {
      reference: booking.reference || String(booking._id),
      car: car?.licensePlate ? `${car.name} (${car.licensePlate})` : car?.name || '?',
      driver: driver?.fullName || '?',
      amount: charge.amount,
      currency: charge.currency,
      reason: charge.reason,
      type: charge.type,
    },
  }, `charge-approved:${charge._id}`)
}
