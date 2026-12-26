import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import MaintenanceCategory from '../models/MaintenanceCategory'
import RecurringObligation from '../models/RecurringObligation'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceExpensePayment from '../models/MaintenanceExpensePayment'
import { resolveRecurringClassification } from './maintenanceCategories'
import { addMonthsClamped, dayStart, periodKeyFor, round2 } from './recurringObligations'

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

/** GPS category: the owner's GPS type, created once if absent.
 * Identity is the category already linked to a car:gps row when
 * there is one (renaming it must not spawn a twin); the name
 * lookup is only the legacy first-adoption path. Its
 * supercategory is Others by autoSource, never by name. */
const ensureGpsCategory = async (
  supplierId: string,
  linkedCategoryId?: string | null,
): Promise<string | null> => {
  if (linkedCategoryId) {
    return linkedCategoryId
  }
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
      superCategory: bookcarsTypes.CarExpenseSuperCategory.Others,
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
 * fields. Idempotent, and money-safe (26 Dec 2026 audit):
 *
 * - Structure lock: once a period is recorded, the anchor /
 *   frequency / kind / category never move under the paid period
 *   (that orphaned it and showed it due again). The one allowed
 *   anchor move is a paper renewal: new expiry strictly after the
 *   last recorded period, same frequency.
 * - Manual stop: an auto row the operator stopped stays stopped
 *   while the car fields still say the same amount + date; editing
 *   either on the car is new intent and reactivates it. Sync never
 *   resurrects a stopped row on an unrelated car save, and never
 *   clobbers an amount edited on the obligation (that edit writes
 *   back to the car field in the obligation controller).
 * - Adoption: a manual same-kind / GPS-category row is adopted in
 *   place; extra duplicates for the same car identity are stopped
 *   so due never shows twice.
 * - Atomicity: every decision is preflighted, then all writes go
 *   in ONE bulkWrite. A failure leaves the previous rows intact
 *   and the same car save can be retried idempotently.
 */
export const syncCarPaperObligations = async (car: {
  _id: mongoose.Types.ObjectId | string
  supplier: mongoose.Types.ObjectId | string
  deletedAt?: Date | null
} & CarPaperFields, retry = true) => {
  const supplierId = car.supplier.toString()
  const carId = car._id.toString()
  const desired = car.deletedAt ? [] : desiredCarObligations(car)
  const desiredByIdentity = new Map(desired.map((d) => [d.identity, d]))

  const existing = await RecurringObligation.find({ supplier: supplierId, car: carId })
    .sort({ createdAt: 1 })
  const linkedGpsCategory = existing.find((r) => r.autoSource === 'car:gps')?.category?.toString()
  const gpsCategoryId = desiredByIdentity.has('gps') || existing.some((r) => r.autoSource === 'car:gps')
    ? await ensureGpsCategory(supplierId, linkedGpsCategory)
    : null

  // Recorded periods per row (plus the legacy derived-loan key):
  // the structure-lock evidence, read before any write.
  const recordedKeys = [
    ...existing.map((r) => `obl:${r._id.toString()}`),
    `loan:${carId}`,
  ]
  const recordedExpenses = await MaintenanceExpense.find({
    supplier: supplierId, recurringKey: { $in: recordedKeys },
  }).select('recurringKey recurringPeriod date amount paidAmount').lean()
  const recordedPeriods = new Map<string, Date[]>()
  const unpaidRecordedPeriods = new Map<string, Date[]>()
  for (const expense of recordedExpenses) {
    const key = expense.recurringKey as string
    const list = recordedPeriods.get(key) || []
    list.push(new Date(expense.date))
    recordedPeriods.set(key, list)
    if (Number(expense.paidAmount || 0) < Number(expense.amount || 0) - 0.005) {
      const unpaid = unpaidRecordedPeriods.get(key) || []
      unpaid.push(new Date(expense.date))
      unpaidRecordedPeriods.set(key, unpaid)
    }
  }
  const recordedFor = (rowId: string, identity: CarObligationIdentity): Date[] => [
    ...(recordedPeriods.get(`obl:${rowId}`) || []),
    ...(identity === 'loan' ? recordedPeriods.get(`loan:${carId}`) || [] : []),
  ]

  const candidatesFor = (identity: CarObligationIdentity, spec?: DesiredCarObligation) => {
    const auto = existing.filter((r) => r.autoSource === `car:${identity}`)
    if (auto.length) {
      return auto
    }
    if (identity === 'gps') {
      return existing.filter((r) => gpsCategoryId && r.category?.toString() === gpsCategoryId && !r.autoSource)
    }
    return spec ? existing.filter((r) => r.kind === spec.kind && !r.autoSource) : []
  }

  type BulkOp = Record<string, unknown>
  const ops: BulkOp[] = []
  const now = new Date()
  // Car moved to another agency: old-supplier auto rows stop.
  ops.push({
    updateMany: {
      filter: { car: carId, supplier: { $ne: supplierId }, autoSource: { $type: 'string' }, active: true },
      update: { $set: { active: false, updatedAt: now } },
    },
  })

  for (const identity of ALL_IDENTITIES) {
    const spec = desiredByIdentity.get(identity)
    const candidates = candidatesFor(identity, spec)
    const row = candidates[0]
    // Duplicate identities for one car: stop every extra row.
    for (const extra of candidates.slice(1)) {
      if (extra.active) {
        ops.push({
          updateOne: {
            filter: { _id: extra._id },
            update: { $set: { active: false, updatedAt: now } },
          },
        })
      }
    }
    if (!spec) {
      if (row && row.autoSource === `car:${identity}` && row.active) {
        ops.push({
          updateOne: { filter: { _id: row._id }, update: { $set: { active: false, updatedAt: now } } },
        })
      }
      continue
    }
    // Manual stop respected: same amount + same anchor as the
    // stopped row means this save changed nothing about it.
    const manualStop = !!row && !row.active && row.autoSource === `car:${identity}`
      && Math.abs(row.amount - spec.amount) < 0.005
      && new Date(row.firstDueDate).getTime() === spec.firstDueDate.getTime()
    if (manualStop) {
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
    const fields: Record<string, unknown> = {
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
      const recorded = recordedFor(row._id.toString(), identity)
      const unpaidRecorded = unpaidRecordedPeriods.get(`obl:${row._id.toString()}`) || []
      if (recorded.length) {
        // Structure lock (see header): keep the paid periods'
        // anchor/frequency/category; renewal may move a paper
        // anchor forward past the last recorded period only.
        const lastRecorded = new Date(Math.max(...recorded.map((d) => d.getTime())))
        const renewalMove = identity !== 'loan'
          && unpaidRecorded.length === 0
          && spec.frequency === row.frequency
          && spec.firstDueDate.getTime() > lastRecorded.getTime()
          && spec.firstDueDate.getTime() > new Date(row.firstDueDate).getTime()
        // Fix round 2: reversing a paper renewal rolls the car
        // expiry back to the recorded period's due date; the anchor
        // must follow it back or the unpaid due vanishes until the
        // (unpaid) new expiry. Only an exact UNPAID recorded-period
        // date may move the anchor back: a stale/manual edit back
        // to a paid period keeps the renewal anchor (structure
        // lock), so periods stay aligned either way.
        const rollbackMove = identity !== 'loan'
          && spec.frequency === row.frequency
          && spec.firstDueDate.getTime() < new Date(row.firstDueDate).getTime()
          && unpaidRecorded.some((d) => dayStart(d).getTime() === spec.firstDueDate.getTime())
        fields.frequency = row.frequency
        fields.frequencyMonths = row.frequencyMonths
        fields.kind = row.kind
        fields.category = row.category || fields.category
        fields.firstDueDate = renewalMove || rollbackMove ? spec.firstDueDate : row.firstDueDate
        if (identity === 'loan') {
          fields.endDate = row.endDate || spec.endDate
        }
      }
      const setFields = {
        ...Object.fromEntries(
          Object.entries(fields).filter(([, value]) => value !== undefined),
        ),
        updatedAt: now,
      }
      const unsetFields = Object.fromEntries(
        Object.entries(fields)
          .filter(([, value]) => value === undefined)
          .map(([key]) => [key, '']),
      )
      ops.push({
        updateOne: {
          filter: { _id: row._id },
          update: {
            $set: setFields,
            ...(Object.keys(unsetFields).length ? { $unset: unsetFields } : {}),
          },
        },
      })
    } else {
      ops.push({
        insertOne: {
          document: {
            ...Object.fromEntries(
              Object.entries(fields).filter(([, value]) => value !== undefined),
            ),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    }
  }
  if (ops.length) {
    try {
      await RecurringObligation.bulkWrite(ops as never, { ordered: true })
    } catch (err) {
      // Concurrent sync won the unique autoSource index: the row
      // exists now; one retry converges on it instead of a 500.
      if ((err as { code?: number })?.code !== 11000 || !retry) {
        throw err
      }
      return syncCarPaperObligations(car, false)
    }
  }
  const activeRows = await RecurringObligation.find({
    supplier: supplierId, car: carId, active: true, autoSource: { $type: 'string' },
  })
  // Legacy loan conversion (one paid source): instalments recorded
  // against the derived loan key, or as unkeyed LoanPayment bills,
  // are adopted onto the stored loan row's periods. Without this,
  // creating the stored row would show already-paid months due
  // again. A period that already has its own expense is left alone.
  const loanRow = activeRows.find((row) => row.autoSource === 'car:loan')
  if (loanRow && !car.deletedAt) {
    const key = `obl:${loanRow._id.toString()}`
    await MaintenanceExpense.updateMany(
      { supplier: supplierId, car: carId, recurringKey: `loan:${carId}` },
      { $set: { recurringKey: key, recurringObligation: loanRow._id } },
    )
    const [legacy, keyed] = await Promise.all([
      MaintenanceExpense.find({
        supplier: supplierId, car: carId,
        type: bookcarsTypes.MaintenanceExpenseType.LoanPayment,
        $or: [{ recurringKey: { $exists: false } }, { recurringKey: null }, { recurringKey: '' }],
      }).sort({ date: 1, createdAt: 1 }),
      MaintenanceExpense.find({ supplier: supplierId, recurringKey: key })
        .sort({ recurringPeriod: 1 }),
    ])
    // Fix round 2 (P0): adoption is AMOUNT-aware. Legacy partial
    // payments recorded as their own bills (1000 + 2000 toward a
    // 3000 instalment) must land on the SAME period, and a
    // partial-amount bill must not close a period: the period bill
    // is the instalment. Allocation follows cumulative paid, the
    // same reading the derived loan used, so due totals and
    // arrears do not change shape at adoption. Same-period
    // partials merge into the period expense (payments moved,
    // declared paid summed, duplicate bill removed with a note).
    const instalment = round2(Number(loanRow.amount || 0))
    const anchor = dayStart(new Date(loanRow.firstDueDate))
    const periodAt = (index: number) => periodKeyFor(
      addMonthsClamped(anchor, index), bookcarsTypes.RecurringFrequency.Monthly,
    )
    // Re-audit cf4585f4: a keyed period bill below the instalment
    // is NOT repaired up. It may be a top-up bill recorded after
    // legacy cover (amount = remainder, paid in full) or a bill
    // from before an instalment rise; raising it invents arrears
    // for a period that was already settled. Amount edits are
    // never retroactive, here included.
    const byPeriod = new Map(keyed.map((row) => [row.recurringPeriod as string, row]))
    let index = 0
    const periodExpense = () => byPeriod.get(periodAt(index))
    const periodFull = () => {
      const row = periodExpense()
      return !!row && Number(row.paidAmount || 0) >= Math.max(instalment, Number(row.amount || 0)) - 0.005
    }
    for (const expense of legacy) {
      while (index < 600 && periodFull()) {
        index += 1
      }
      if (index >= 600) {
        break
      }
      const period = periodAt(index)
      const target = periodExpense()
      if (!target) {
        expense.recurringKey = key
        expense.recurringPeriod = period
        expense.recurringObligation = loanRow._id
        if (instalment > 0 && Number(expense.amount || 0) < instalment) {
          expense.amount = instalment
        }
        await expense.save()
        byPeriod.set(period, expense)
      } else {
        await MaintenanceExpensePayment.updateMany(
          { expense: expense._id },
          { $set: { expense: target._id } },
        )
        target.paidAmount = round2(Number(target.paidAmount || 0) + Number(expense.paidAmount || 0))
        target.amount = Math.max(
          Number(target.amount || 0), Number(target.paidAmount || 0),
        )
        target.note = [target.note, 'legacy partial instalment merged at adoption']
          .filter(Boolean).join(' — ').slice(0, 1000)
        await target.save()
        await MaintenanceExpense.deleteOne({ _id: expense._id })
      }
    }
  }
  return activeRows
}
