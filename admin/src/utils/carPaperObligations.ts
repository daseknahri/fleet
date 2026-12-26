import * as bookcarsTypes from ':bookcars-types'

/**
 * 26 Dec 2026 final model - the BACKEND owns the paper/GPS/credit
 * recurrent obligations: amounts + expiry ride on the car payload
 * and backend utils/carPaperObligations syncs the rows
 * idempotently (autoSource). The admin must NOT upsert them too
 * (double door = duplicates), so this file only finds a car's
 * existing row for legacy load-back in UpdateCar (cars saved
 * before amounts lived on the car). GPS identity is its
 * autoSource, never its name.
 */
const carIdOf = (obligation: bookcarsTypes.RecurringObligation): string => (
  typeof obligation.car === 'string' ? obligation.car : obligation.car?._id || ''
)

export const findCarPaperObligation = (
  obligations: bookcarsTypes.RecurringObligation[],
  carId: string,
  kind: bookcarsTypes.RecurringObligationKind,
): bookcarsTypes.RecurringObligation | undefined => obligations.find((obligation) => (
  obligation.active
  && carIdOf(obligation) === carId
  && (kind === bookcarsTypes.RecurringObligationKind.Other
    ? obligation.autoSource === 'car:gps'
    : obligation.kind === kind)
))
