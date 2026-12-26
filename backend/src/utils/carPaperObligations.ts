import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import MaintenanceCategory from '../models/MaintenanceCategory'
import RecurringObligation from '../models/RecurringObligation'
import { resolveRecurringClassification } from './maintenanceCategories'
import { addMonthsClamped, dayStart, round2 } from './recurringObligations'

/**
 * 26 Dec 2026 adjusted C — car detail is where papers + credit are
 * entered; the recurrent expense obligation is auto-created/updated
 * from there, idempotently. One row per car per identity:
 *
 * - insurance / vignette / technical inspection / GPS: amount +
 *   expiry on the car -> annual obligation anchored at the expiry
 *   (the due the expense tab shows; paying it is money only, like
 *   oil — it never forces a paper upload).
 * - credit / leasing / instalments: instalment + first/next due ->
 *   monthly loan obligation, end-capped by durationMonths.
 * - cash financing, a paper amount without expiry, or an expiry
 *   without amount invents nothing (the due list still hints
 *   needs-amount for a known expiry).
 * - oil / other car work is Maintenance (schedule/work order) only
 *   and never lands here.
 *
 * The paper file itself is manual in car detail (delete old, add
 * new); editing the expiry there re-syncs the linked obligation's
 * next due through this same sync. Clearing amount/expiry (or
 * switching financing to cash) deactivates the auto row; manual
 * agency obligations (car absent) are never touched. A manual
 * same-kind obligation already on the car is adopted (updated in
 * place, stamped autoSource) instead of duplicated — two rows
 * would show due twice.
 */

export type CarObligationIdentity = 'insurance' | 'vignette' | 'visite' | 'gps' | 'loan'

export interface DesiredCarObligation {
  identity: CarObligationIdentity
  autoSource: string
  kind: bookcarsTypes.RecurringObligationKind
  title: string
  amount: number
  frequency: bookcarsTypes.RecurringFrequency
  firstDueDate: Date
  endDate?: Date
  vendor?: string
}

interface CarPaperFields {
  name?: string
  insuranceAmount?: number | null
  insuranceExpiryDate?: Date | string | null
  insuranceProvider?: string | null
  vignetteAmount?: number | null
  vignetteExpiryDate?: Date | string | null
  technicalInspectionAmount?: number | null
  technicalInspectionExpiryDate?: Date | string | null
  gpsAmount?: number | null
  gpsExpiryDate?: Date | string | null
  financing?: {
    type?: string | null
    instalmentAmount?: number | null
    firstDueDate?: Date | string | null
    nextDueDate?: Date | string | null
    durationMonths?: number | null
    lender?: string | null
  } | null
}

const validDate = (value: Date | string | null | undefined): Date | null => {
  if (!value) {
    return null
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : dayStart(date)
}

const validAmount = (value: number | null | undefined): number | null => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? round2(value) : null
)

const PAPER_SPECS: Array<{
  identity: CarObligationIdentity
  kind: bookcarsTypes.RecurringObligationKind
  title: string
  amountField: 'insuranceAmount' | 'vignetteAmount' | 'technicalInspectionAmount' | 'gpsAmount'
  expiryField: 'insuranceExpiryDate' | 'vignetteExpiryDate' | 'technicalInspectionExpiryDate' | 'gpsExpiryDate'
}> = [
  {
    identity: 'insurance', kind: bookcarsTypes.RecurringObligationKind.Insurance, title: 'Insurance',
    amountField: 'insuranceAmount', expiryField: 'insuranceExpiryDate',
  },
  {
    identity: 'vignette', kind: bookcarsTypes.RecurringObligationKind.Vignette, title: 'Vignette',
    amountField: 'vignetteAmount', expiryField: 'vignetteExpiryDate',
  },
  {
    identity: 'visite', kind: bookcarsTypes.RecurringObligationKind.Visite, title: 'Technical inspection',
    amountField: 'technicalInspectionAmount', expiryField: 'technicalInspectionExpiryDate',
  },
  {
    // GPS is the owner's category (one list), kind mirror 'other'.
    identity: 'gps', kind: bookcarsTypes.RecurringObligationKind.Other, title: 'GPS',
    amountField: 'gpsAmount', expiryField: 'gpsExpiryDate',
  },
]

/** Pure: the obligations this car's papers + credit should have. */
export const desiredCarObligations = (car: CarPaperFields): DesiredCarObligation[] => {
  const out: DesiredCarObligation[] = []
  for (const spec of PAPER_SPECS) {
    const amount = validAmount(car[spec.amountField])
    const expiry = validDate(car[spec.expiryField])
    if (!amount || !expiry) {
      continue
    }
    out.push({
      identity: spec.identity,
      autoSource: `car:${spec.identity}`,
      kind: spec.kind,
      title: spec.title,
      amount,
      frequency: bookcarsTypes.RecurringFrequency.Annual,
      firstDueDate: expiry,
      vendor: spec.identity === 'insurance' ? car.insuranceProvider || undefined : undefined,
    })
  }
  const f = car.financing
  if (f && f.type && f.type !== bookcarsTypes.CarFinancingType.Cash) {
    const amount = validAmount(f.instalmentAmount)
    const anchor = validDate(f.firstDueDate) || validDate(f.nextDueDate)
    if (amount && anchor) {
      const duration = f.firstDueDate && Number.isInteger(f.durationMonths) && (f.durationMonths as number) > 0
        ? f.durationMonths as number
        : undefined
      out.push({
        identity: 'loan',
        autoSource: 'car:loan',
        kind: bookcarsTypes.RecurringObligationKind.Loan,
        title: car.name || 'Loan',
        amount,
        frequency: bookcarsTypes.RecurringFrequency.Monthly,
        firstDueDate: anchor,
        endDate: duration ? addMonthsClamped(anchor, duration - 1) : undefined,
        vendor: f.lender || undefined,
      })
    }
  }
  return out
}

const ALL_IDENTITIES: CarObligationIdentity[] = ['insurance', 'vignette', 'visite', 'gps', 'loan']

/** GPS category: the owner's 'GPS' type, created once if absent. */
const ensureGpsCategory = async (supplierId: string): Promise<string | null> => {
  const existing = await MaintenanceCategory.findOne({
    supplier: supplierId,
    name: { $regex: /^gps$/i },
  }).select('_id active').lean()
  if (existing) {
    return existing._id.toString()
  }
  try {
    const created = await MaintenanceCategory.create({
      supplier: supplierId, name: 'GPS', active: true,
    } as never)
    return created._id.toString()
  } catch {
    const retry = await MaintenanceCategory.findOne({
      supplier: supplierId, name: { $regex: /^gps$/i },
    }).select('_id').lean()
    return retry ? retry._id.toString() : null
  }
}

/**
 * Sync the car's auto obligations to its current paper/credit
 * fields. Idempotent: re-running with the same car updates the same
 * rows in place (never a second row per identity). Returns the
 * active auto rows after the sync.
 */
export const syncCarPaperObligations = async (car: {
  _id: mongoose.Types.ObjectId | string
  supplier: mongoose.Types.ObjectId | string
  deletedAt?: Date | null
} & CarPaperFields) => {
  const supplierId = car.supplier.toString()
  const carId = car._id.toString()
  const desired = car.deletedAt ? [] : desiredCarObligations(car)
  const desiredByIdentity = new Map(desired.map((d) => [d.identity, d]))

  // Car moved to another agency (admin update): its auto rows under
  // the old supplier stop showing due there.
  await RecurringObligation.updateMany(
    { car: carId, supplier: { $ne: supplierId }, autoSource: { $type: 'string' }, active: true },
    { $set: { active: false } },
  )
  const existing = await RecurringObligation.find({ supplier: supplierId, car: carId })
    .sort({ createdAt: 1 })
  // GPS manual rows carry kind 'other' + the GPS category; resolve
  // that category once so a manual GPS row is adopted, not doubled.
  const gpsCategoryId = desiredByIdentity.has('gps') || existing.some((r) => r.autoSource === 'car:gps')
    ? await ensureGpsCategory(supplierId)
    : null

  const rowFor = (identity: CarObligationIdentity, spec?: DesiredCarObligation) => {
    const auto = existing.find((r) => r.autoSource === `car:${identity}`)
    if (auto) {
      return auto
    }
    if (identity === 'gps') {
      return existing.find((r) => gpsCategoryId && r.category?.toString() === gpsCategoryId)
    }
    // Adopt a manual same-kind row (one-per-car kinds) in place.
    return spec ? existing.find((r) => r.kind === spec.kind && !r.autoSource) : undefined
  }

  const active: InstanceType<typeof RecurringObligation>[] = []
  for (const identity of ALL_IDENTITIES) {
    const spec = desiredByIdentity.get(identity)
    const row = rowFor(identity, spec)
    if (!spec) {
      // Cleared on the car: deactivate the auto row only. A manual
      // row the sync never adopted stays the operator's.
      if (row && row.autoSource === `car:${identity}` && row.active) {
        row.active = false
        await row.save()
      }
      continue
    }
    let categoryId: string | null = null
    if (identity === 'gps') {
      categoryId = gpsCategoryId
    } else {
      const classification = await resolveRecurringClassification({
        supplierId, kind: spec.kind, currentCategoryId: row?.category?.toString() || null,
      }).catch(() => null)
      categoryId = classification?.categoryId || row?.category?.toString() || null
    }
    const fields = {
      supplier: new mongoose.Types.ObjectId(supplierId),
      car: new mongoose.Types.ObjectId(carId),
      kind: spec.kind,
      category: categoryId ? new mongoose.Types.ObjectId(categoryId) : undefined,
      title: spec.title,
      amount: spec.amount,
      frequency: spec.frequency,
      frequencyMonths: undefined,
      firstDueDate: spec.firstDueDate,
      endDate: spec.endDate,
      vendor: spec.vendor,
      active: true,
      autoSource: spec.autoSource,
    }
    if (row) {
      Object.assign(row, fields)
      await row.save()
      active.push(row)
    } else {
      try {
        active.push(await RecurringObligation.create(fields as never))
      } catch (err) {
        // Concurrent sync won the unique autoSource index: update
        // that row instead of surfacing a duplicate-key 500.
        if ((err as { code?: number })?.code !== 11000) {
          throw err
        }
        const winner = await RecurringObligation.findOne({
          supplier: supplierId, car: carId, autoSource: spec.autoSource,
        })
        if (!winner) {
          throw err
        }
        Object.assign(winner, fields)
        await winner.save()
        active.push(winner)
      }
    }
  }
  return active
}
