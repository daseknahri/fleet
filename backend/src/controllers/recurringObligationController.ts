import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Car from '../models/Car'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceExpensePayment from '../models/MaintenanceExpensePayment'
import CashSession from '../models/CashSession'
import RentalPayment from '../models/RentalPayment'
import RecurringObligation from '../models/RecurringObligation'
import AgentSettlement from '../models/AgentSettlement'
import ClientCredit from '../models/ClientCredit'
import { linkExpensePaymentToBank, linkExpensePaymentToCash, recomputeExpensePaid } from '../utils/expensePayment'
import { isBankLikeExpenseMethod } from '../utils/expensePaymentCap'
import { getFinancingPaidByCar } from '../utils/financingPaid'
import {
  cashFlowGroupForExpenseType,
  currentMonthKey,
  dayStart,
  dueStatusFor,
  emptyOuts,
  expenseTypeForKind,
  frequencyMonthsFor,
  isOccurrence,
  isOnePerCarKind,
  loanCoveredForOccurrence,
  monthRange,
  occurrencesBetween,
  periodKeyFor,
  round2,
} from '../utils/recurringObligations'
import { AgencyPermission, agencySupplierId, hasAgencyPermission } from '../utils/agencyAuthorization'
import { resolveRecurringClassification } from '../utils/maintenanceCategories'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import * as bookcarsHelper from ':bookcars-helper'
import { syncCarPaperObligations } from '../utils/carPaperObligations'
import * as logger from '../utils/logger'
import i18n from '../lang/i18n'

/**
 * 25 Dec 2026 (Track B) — monthly car payment + assurance + other
 * recurring costs in cash flow.
 *
 * One loop, no parallel money system:
 * - Adjusted C: papers/GPS/credit entered on the car auto-create/
 *   update their stored row (utils/carPaperObligations). A legacy
 *   car never re-saved since still derives its loan from
 *   Car.financing here; the stored row suppresses the derived one.
 * - Tax / rent / other manual obligations stay manual (per car or
 *   agency-level, expense tab). A car whose paper expiry is known
 *   but which has no amount yet surfaces as a "needs amount" hint
 *   — the app never invents a premium. Paying a due is money only
 *   (method chosen at pay time); it never forces a paper upload.
 * - Recording a payment creates ONE MaintenanceExpense for the
 *   period (unique supplier+recurringKey+recurringPeriod) plus a
 *   MaintenanceExpensePayment through the existing expense-payment
 *   flow (cash -> Cash Journal Out, wire/card/other -> bank journal
 *   Out, reversal and reports unchanged). A second tap / re-record
 *   of a paid period is refused 409, never double-posted.
 * - Nothing auto-pays: every payment is a manual confirm.
 */

interface ObligationDef {
  key: string
  kind: bookcarsTypes.RecurringObligationKind
  // 26 Dec 2026 - owner type (category) + its system key, so the due
  // label shows GPS and the paid expense lands in the GPS category.
  categoryId?: string
  categoryName?: string
  categorySystemKey?: bookcarsTypes.MaintenanceExpenseType
  title: string
  supplier: string
  carId?: string
  carName?: string
  licensePlate?: string
  vendor?: string
  amount: number
  frequency: bookcarsTypes.RecurringFrequency
  frequencyMonths?: number
  anchor: Date
  endDate?: Date | null
  maxCount?: number
  source: 'financing' | 'obligation'
  autoDebit?: boolean
  obligationId?: string
  autoSource?: string
  superCategory: bookcarsTypes.CarExpenseSuperCategory
  categorySuperCategory?: bookcarsTypes.CarExpenseSuperCategory
  paperFiled?: boolean
  paperExpiryDate?: Date
}

const getScope = (req: Request): Record<string, unknown> => {
  if (req.user?.type === bookcarsTypes.UserType.Admin && !agencySupplierId(req)) {
    return {}
  }
  return { supplier: agencySupplierId(req) || '000000000000000000000000' }
}

/**
 * 26 Dec 2026 audit: credit terms and auto paper/loan rows are
 * Owner/Manager only (ManageExpenseCategories is exactly that
 * pair), plus the agency owner (Supplier) and platform admin.
 * Mechanic/Accountant/staff never see or edit them server-side,
 * whatever the UI hides.
 */
export const canSeeCarCredit = (req: Request): boolean => (
  req.user?.type === bookcarsTypes.UserType.Admin
  || req.user?.type === bookcarsTypes.UserType.Supplier
  || hasAgencyPermission(req.agency, AgencyPermission.ManageExpenseCategories)
)
const AUTO_PRIVATE_SOURCES = ['car:loan', 'car:insurance', 'car:vignette', 'car:visite']
const isPrivateDef = (def: ObligationDef): boolean => (
  def.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
  || (!!def.autoSource && AUTO_PRIVATE_SOURCES.includes(def.autoSource))
)

const isDuplicateKeyError = (err: unknown): boolean => (
  typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000
)

const buildDefs = async (req: Request): Promise<ObligationDef[]> => {
  const scope = getScope(req)
  const [obligations, cars] = await Promise.all([
    RecurringObligation.find({ ...scope, active: true }).populate('car', 'name licensePlate deletedAt documents insuranceExpiryDate vignetteExpiryDate technicalInspectionExpiryDate financing').populate('category', 'name systemKey active superCategory').lean(),
    Car.find({ ...scope, deletedAt: null })
      .select('name licensePlate supplier financing insuranceProvider insuranceExpiryDate')
      .lean(),
  ])
  const defs: ObligationDef[] = obligations
    // A trashed car shows no due (manual rows included); restore
    // re-syncs auto rows and manual rows become visible again.
    .filter((o) => !(o.car as unknown as { deletedAt?: Date | null } | null)?.deletedAt)
    .map((o) => {
    const car = o.car as unknown as {
      _id: mongoose.Types.ObjectId, name?: string, licensePlate?: string, deletedAt?: Date | null,
      documents?: Array<{ kind?: string, expiryDate?: Date | string }>,
      insuranceExpiryDate?: Date | string, vignetteExpiryDate?: Date | string,
      technicalInspectionExpiryDate?: Date | string,
      financing?: { autoDebit?: boolean },
    } | null
    const category = o.category as unknown as {
      _id: mongoose.Types.ObjectId, name?: string,
      systemKey?: bookcarsTypes.MaintenanceExpenseType,
      superCategory?: bookcarsTypes.CarExpenseSuperCategory,
    } | null
    const superCategory = bookcarsHelper.carExpenseSuperCategory({
      autoSource: o.autoSource, kind: o.kind,
      systemKey: category?.systemKey, categorySuperCategory: category?.superCategory,
    })
    // Paper chip evidence: a filed document of this kind whose
    // expiry runs past the current due anchor = new paper already
    // replaced in car detail. Paid status stays separate.
    const paperKind = o.autoSource === 'car:insurance' || o.kind === bookcarsTypes.RecurringObligationKind.Insurance
      ? 'insurance'
      : o.autoSource === 'car:vignette' || o.kind === bookcarsTypes.RecurringObligationKind.Vignette
        ? 'vignette'
        : o.autoSource === 'car:visite' || o.kind === bookcarsTypes.RecurringObligationKind.Visite
          ? 'technicalInspection'
          : null
    const paperExpiryRaw = paperKind === 'insurance'
      ? car?.insuranceExpiryDate
      : paperKind === 'vignette'
        ? car?.vignetteExpiryDate
        : paperKind === 'technicalInspection'
          ? car?.technicalInspectionExpiryDate
          : undefined
    const paperExpiryDate = paperExpiryRaw ? new Date(paperExpiryRaw) : undefined
    const anchorDay = dayStart(new Date(o.firstDueDate)).getTime()
    const paperFiled = !!paperKind && !!paperExpiryDate
      && dayStart(paperExpiryDate).getTime() > anchorDay
      && (car?.documents || []).some((doc) => doc.kind === paperKind
        && doc.expiryDate
        && dayStart(new Date(doc.expiryDate)).getTime() > anchorDay)
    return {
      key: `obl:${o._id.toString()}`,
      kind: o.kind,
      categoryId: category?._id?.toString(),
      categoryName: category?.name,
      categorySystemKey: category?.systemKey,
      title: o.title,
      supplier: o.supplier.toString(),
      carId: car?._id?.toString(),
      carName: car?.name,
      licensePlate: car?.licensePlate,
      vendor: o.vendor,
      amount: o.amount,
      frequency: o.frequency,
      frequencyMonths: o.frequencyMonths,
      anchor: new Date(o.firstDueDate),
      endDate: o.endDate ? new Date(o.endDate) : null,
      source: 'obligation' as const,
      obligationId: o._id.toString(),
      autoSource: o.autoSource,
      superCategory,
      categorySuperCategory: category?.superCategory,
      autoDebit: o.autoSource === 'car:loan' ? !!car?.financing?.autoDebit : undefined,
      paperFiled: paperKind ? paperFiled : undefined,
      paperExpiryDate,
    }
  })
  const manualLoanCars = new Set(
    defs.filter((d) => d.kind === bookcarsTypes.RecurringObligationKind.Loan && d.carId).map((d) => d.carId),
  )
  for (const car of cars) {
    const f = car.financing
    if (!f || !f.type || f.type === bookcarsTypes.CarFinancingType.Cash) {
      continue
    }
    const instalment = Number(f.instalmentAmount || 0)
    const anchorRaw = f.firstDueDate || f.nextDueDate
    if (!(instalment > 0) || !anchorRaw || Number.isNaN(new Date(anchorRaw).getTime())) {
      continue
    }
    if (manualLoanCars.has(car._id.toString())) {
      continue
    }
    defs.push({
      key: `loan:${car._id.toString()}`,
      kind: bookcarsTypes.RecurringObligationKind.Loan,
      title: car.name,
      supplier: car.supplier.toString(),
      carId: car._id.toString(),
      carName: car.name,
      licensePlate: car.licensePlate,
      vendor: f.lender,
      amount: instalment,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      anchor: new Date(anchorRaw),
      maxCount: f.firstDueDate && f.durationMonths ? f.durationMonths : undefined,
      source: 'financing',
      autoDebit: !!f.autoDebit,
      superCategory: bookcarsTypes.CarExpenseSuperCategory.Credit,
    })
  }
  // Server-side role gate: private credit/auto-paper rows never
  // leave the server for Mechanic/Accountant/staff callers.
  return canSeeCarCredit(req) ? defs : defs.filter((def) => !isPrivateDef(def))
}

const buildDueItems = async (req: Request, month: string): Promise<bookcarsTypes.RecurringDueItem[]> => {
  const range = monthRange(month)
  if (!range) {
    return []
  }
  const scope = getScope(req)
  const defs = await buildDefs(req)
  const keys = defs.map((d) => d.key)
  const periodExpenses = keys.length
    ? await MaintenanceExpense.find({ ...scope, recurringKey: { $in: keys } })
      .select('recurringKey recurringPeriod amount paidAmount').lean()
    : []
  const expenseByPeriod = new Map(periodExpenses.map((e) => [`${e.recurringKey}|${e.recurringPeriod}`, e]))
  const loanCarIds = defs.filter((d) => d.kind === bookcarsTypes.RecurringObligationKind.Loan && d.carId).map((d) => d.carId as string)
  const financingPaid = await getFinancingPaidByCar(loanCarIds)
  const now = new Date()
  // Overdue lookback: unpaid occurrences from the last 24 months plus
  // everything due inside the viewed month. 26 Dec 2026: the inbox
  // also shows the next 30 days in advance (advance30), so a paper
  // expiring early next month is visible before it is urgent.
  const advance30 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30)
  const from = new Date(range.start.getFullYear(), range.start.getMonth() - 24, 1)
  const monthEnd = new Date(range.end.getTime() - 86400000)
  const to = advance30 > monthEnd ? advance30 : monthEnd
  const items: bookcarsTypes.RecurringDueItem[] = []
  for (const def of defs) {
    const occurrences = occurrencesBetween(def.anchor, def.frequency, from, to, {
      maxCount: def.maxCount,
      endDate: def.endDate,
      frequencyMonths: def.frequencyMonths,
    })
    for (const occ of occurrences) {
      const expense = expenseByPeriod.get(`${def.key}|${occ.period}`)
      const expensePaid = expense ? Number(expense.paidAmount || 0) : 0
      // Money audit: ONE paid source per credit. A stored loan row
      // reads only its own period expenses; the legacy financing
      // total covers only the derived (no stored row) loan. The
      // old max() of both masked double records and invented cover.
      const legacyCovered = def.source === 'financing' && def.carId
        ? loanCoveredForOccurrence(occ.index, def.amount, financingPaid.get(def.carId) || 0)
        : 0
      const paidAmount = round2(def.source === 'financing' ? legacyCovered : expensePaid)
      // Amount edits are never retroactive: a recorded period keeps
      // its own bill (expense.amount); the new amount prices only
      // periods with no expense yet.
      const periodAmount = expense ? Number(expense.amount || def.amount) : def.amount
      const remainingAmount = round2(Math.max(0, periodAmount - paidAmount))
      const inMonth = occ.dueDate >= range.start && occ.dueDate < range.end
      const inAdvance = occ.dueDate > now && occ.dueDate <= advance30
      if (!inMonth && !inAdvance && remainingAmount <= 0.005) {
        continue
      }
      items.push({
        key: def.key,
        kind: def.kind,
        category: def.categoryId || null,
        categoryName: def.categoryName,
        categorySystemKey: def.categorySystemKey,
        title: def.title,
        supplier: def.supplier,
        car: def.carId ? { _id: def.carId, name: def.carName || '', licensePlate: def.licensePlate } : null,
        vendor: def.vendor,
        frequency: def.frequency,
        frequencyMonths: def.frequencyMonths,
        dueDate: occ.dueDate,
        period: occ.period,
        amount: periodAmount,
        paidAmount,
        remainingAmount,
        status: dueStatusFor(occ.dueDate, remainingAmount, paidAmount, now),
        source: def.source,
        autoDebit: def.autoDebit,
        expenseId: expense?._id.toString(),
        superCategory: def.superCategory,
        autoSource: def.autoSource,
        paperFiled: def.paperFiled,
        paperExpiryDate: def.paperExpiryDate,
      })
    }
  }
  // Car-papers hints (25 Dec 2026 fullproc C): the car Documents
  // expiry is the legal date; the obligation is the money. When the
  // expiry is known but no amount obligation exists yet, surface it
  // here once (assurance / vignette / visite) and ask for the amount
  // - the app never invents it, and the document date itself is
  // never edited from the money panel.
  const paperKinds: Array<{
    kind: bookcarsTypes.RecurringObligationKind
    field: 'insuranceExpiryDate' | 'vignetteExpiryDate' | 'technicalInspectionExpiryDate' | 'gpsExpiryDate'
    keyPrefix: string
    title?: string
  }> = [
    { kind: bookcarsTypes.RecurringObligationKind.Insurance, field: 'insuranceExpiryDate', keyPrefix: 'insurance-hint' },
    { kind: bookcarsTypes.RecurringObligationKind.Vignette, field: 'vignetteExpiryDate', keyPrefix: 'vignette-hint' },
    { kind: bookcarsTypes.RecurringObligationKind.Visite, field: 'technicalInspectionExpiryDate', keyPrefix: 'visite-hint' },
    // GPS kind mirror is 'other' (owner category); covered-check
    // below keys on the auto row title for this one.
    { kind: bookcarsTypes.RecurringObligationKind.Other, field: 'gpsExpiryDate', keyPrefix: 'gps-hint', title: 'GPS' },
  ]
  const cars = await Car.find({
    ...scope,
    deletedAt: null,
    $or: paperKinds.map((paper) => ({ [paper.field]: { $ne: null } })),
  })
    .select('name licensePlate supplier insuranceProvider insuranceExpiryDate vignetteExpiryDate technicalInspectionExpiryDate gpsExpiryDate').lean()
  for (const paper of paperKinds) {
    const coveredCars = new Set(
      defs.filter((d) => d.carId && (paper.title
        ? d.autoSource === 'car:gps'
        : d.kind === paper.kind)).map((d) => d.carId),
    )
    for (const car of cars) {
      const expiryRaw = car[paper.field]
      if (coveredCars.has(car._id.toString()) || !expiryRaw) {
        continue
      }
      const expiry = dayStart(new Date(expiryRaw))
      const inMonth = expiry >= range.start && expiry < range.end
      const inAdvance = expiry > now && expiry <= advance30
      const overdueRecent = expiry < dayStart(now) && expiry >= from
      if (!inMonth && !inAdvance && !overdueRecent) {
        continue
      }
      // Auto paper hints are Owner/Manager only; GPS (Others) is not.
      if (!canSeeCarCredit(req) && paper.kind !== bookcarsTypes.RecurringObligationKind.Other) {
        continue
      }
      items.push({
        key: `${paper.keyPrefix}:${car._id.toString()}`,
        kind: paper.kind,
        title: paper.title || car.name,
        supplier: car.supplier.toString(),
        car: { _id: car._id.toString(), name: car.name, licensePlate: car.licensePlate },
        vendor: paper.kind === bookcarsTypes.RecurringObligationKind.Insurance ? car.insuranceProvider : undefined,
        frequency: bookcarsTypes.RecurringFrequency.Annual,
        dueDate: expiry,
        period: periodKeyFor(expiry, bookcarsTypes.RecurringFrequency.Annual),
        amount: 0,
        paidAmount: 0,
        remainingAmount: 0,
        status: dueStatusFor(expiry, 1, 0, now),
        source: 'insuranceExpiry',
        needsAmount: true,
        superCategory: bookcarsHelper.carExpenseSuperCategory({ kind: paper.kind }),
        paperFiled: false,
        paperExpiryDate: expiry,
      })
    }
  }
  return items
    .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
    .slice(0, 200)
}

export const list = async (req: Request, res: Response) => {
  try {
    const rows = await RecurringObligation.find(getScope(req))
      .sort({ active: -1, firstDueDate: 1 })
      .populate('car', 'name licensePlate')
      .populate('category', 'name systemKey active superCategory')
      .lean()
    const visible = rows
      .map((row) => {
        const category = row.category as unknown as {
          systemKey?: bookcarsTypes.MaintenanceExpenseType,
          superCategory?: bookcarsTypes.CarExpenseSuperCategory,
        } | null
        return {
          ...row,
          superCategory: bookcarsHelper.carExpenseSuperCategory({
            autoSource: row.autoSource, kind: row.kind,
            systemKey: category?.systemKey, categorySuperCategory: category?.superCategory,
          }),
        }
      })
      .filter((row) => canSeeCarCredit(req)
        || (row.superCategory !== bookcarsTypes.CarExpenseSuperCategory.Credit
          && !(row.autoSource && AUTO_PRIVATE_SOURCES.includes(row.autoSource))))
    res.json(visible)
  } catch (err) {
    logger.error(`[recurringObligation.list] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

// E2E-B — strict JSON types (R24/R27 pattern): String() coercion
// stored "[object Object]" vendor/note text and a numeric date
// became 1970. Text must be a string, dates ISO strings.
const strictText = (value: unknown): string | null =>
  (value === undefined || value === null ? '' : typeof value === 'string' ? value.trim() : null)
const strictDate = (value: unknown): Date =>
  (typeof value === 'string' && value ? new Date(value) : new Date(Number.NaN))

export const normalizeRecurringObligationPayload = (payload: bookcarsTypes.UpsertRecurringObligationPayload) => {
  const title = strictText(payload.title)
  // 26 Dec 2026 - owner type: undefined = not supplied (keep current
  // on update), null = re-resolve from kind, id = that category.
  const category = payload.category === undefined
    ? undefined
    : payload.category === null || payload.category === ''
      ? null
      : strictText(payload.category)
  const amount = typeof payload.amount === 'number' && Number.isFinite(payload.amount) ? Math.round(payload.amount * 100) / 100 : NaN
  const firstDueDate = strictDate(payload.firstDueDate)
  const endDate = payload.endDate === undefined || payload.endDate === null
    ? null
    : strictDate(payload.endDate)
  const carRaw = payload.car === null || payload.car === undefined ? '' : strictText(payload.car)
  const vendor = strictText(payload.vendor)
  const note = strictText(payload.note)
  if (title === null || title.length > 200
    // Title may be omitted only when a category names the type (the
    // controller defaults it to the category name).
    || (!title && !category)
    || vendor === null || note === null || carRaw === null
    || (payload.category !== undefined && payload.category !== null && payload.category !== '' && typeof payload.category !== 'string')
    || (category !== undefined && category !== null && !mongoose.isValidObjectId(category))
    // E2E-B: active:'false' used to become true (!== false).
    || (payload.active !== undefined && typeof payload.active !== 'boolean')
    // Kind is required in effect, satisfiable via category (the
    // resolver derives the mirror); a sent kind must be a real one.
    || (payload.kind !== undefined
      && !Object.values(bookcarsTypes.RecurringObligationKind).includes(payload.kind))
    || (payload.kind === undefined && !category)
    || !Object.values(bookcarsTypes.RecurringFrequency).includes(payload.frequency)
    // Custom step must be a whole 1-60 months; a named frequency
    // must not smuggle a step that later reads as custom.
    || frequencyMonthsFor(payload.frequency, payload.frequencyMonths) === null
    || (payload.frequency !== bookcarsTypes.RecurringFrequency.Custom
      && payload.frequencyMonths !== undefined && payload.frequencyMonths !== null)
    || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, env.BASE_CURRENCY)
    || Number.isNaN(firstDueDate.getTime())
    || (endDate !== null && (Number.isNaN(endDate.getTime()) || endDate < firstDueDate))
    || (carRaw !== '' && !mongoose.isValidObjectId(carRaw))
    || vendor.length > 160 || note.length > 1000) {
    return null
  }
  return {
    car: carRaw === '' ? undefined : carRaw,
    kind: payload.kind,
    category,
    title: title as string,
    amount,
    frequency: payload.frequency,
    frequencyMonths: payload.frequency === bookcarsTypes.RecurringFrequency.Custom
      ? payload.frequencyMonths
      : undefined,
    firstDueDate,
    endDate,
    vendor: vendor || undefined,
    note: note || undefined,
    active: payload.active ?? true,
  }
}

const resolveSupplierForCar = async (req: Request, carId?: string): Promise<string | null> => {
  const supplierId = agencySupplierId(req)
  if (!carId) {
    return supplierId || null
  }
  const car = await Car.findOne({
    _id: carId,
    deletedAt: null,
    ...(req.user?.type === bookcarsTypes.UserType.Admin ? {} : { supplier: supplierId || '000000000000000000000000' }),
  }).select('supplier').lean()
  return car ? car.supplier.toString() : null
}

// 25 Dec 2026 (fullproc C) - one active car-paper obligation per
// car (assurance/vignette/visite/loan): a second one would show due
// twice and could be paid twice. Edit the existing one instead.
const duplicatePaperObligation = async (
  supplier: string,
  payload: { kind: bookcarsTypes.RecurringObligationKind, car?: string, active: boolean },
  excludeId?: string,
): Promise<boolean> => {
  if (!payload.active || !payload.car || !isOnePerCarKind(payload.kind)) {
    return false
  }
  const existing = await RecurringObligation.findOne({
    supplier,
    car: payload.car,
    kind: payload.kind,
    active: true,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('_id').lean()
  return !!existing
}

// One active row per car per subcategory: two GPS/parking rows for
// the same car would show due twice and could be paid twice.
const duplicateCarCategory = async (
  supplier: string,
  payload: { car?: string, category?: string, active: boolean },
  excludeId?: string,
): Promise<boolean> => {
  if (!payload.active || !payload.car || !payload.category) {
    return false
  }
  const existing = await RecurringObligation.findOne({
    supplier,
    car: payload.car,
    category: payload.category,
    active: true,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('_id').lean()
  return !!existing
}

const OIL_REFUSAL = 'OIL_IN_MAINTENANCE: Oil is done in Maintenance (schedule / complete), where it creates its expense once. It is never a recurring payment.'

export const create = async (req: Request, res: Response) => {
  try {
    const payload = normalizeRecurringObligationPayload(req.body as bookcarsTypes.UpsertRecurringObligationPayload)
    if (!payload) {
      res.status(400).send('Invalid recurring obligation')
      return
    }
    const supplier = await resolveSupplierForCar(req, payload.car)
    if (!supplier) {
      res.status(400).send('Invalid recurring obligation: select a vehicle of your agency, or work inside an agency for an agency-level obligation.')
      return
    }
    // 26 Dec 2026 - resolve the owner type: category must belong to
    // this agency and not be archived; kind is its derived mirror.
    // Legacy kind-only payloads converge onto the system category.
    const classification = await resolveRecurringClassification({
      supplierId: supplier,
      categoryId: payload.category || null,
      kind: payload.kind,
    })
    if (!classification) {
      res.status(400).send('RECURRING_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    if (classification.systemKey === bookcarsTypes.MaintenanceExpenseType.Oil) {
      res.status(409).send(OIL_REFUSAL)
      return
    }
    const resolved = {
      ...payload,
      kind: classification.kind,
      category: classification.categoryId || undefined,
      title: payload.title || classification.categoryName || classification.kind,
    }
    const superCategory = bookcarsHelper.carExpenseSuperCategory({
      kind: resolved.kind, systemKey: classification.systemKey,
      categorySuperCategory: classification.superCategory,
    })
    if (!canSeeCarCredit(req)
      && superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit) {
      res.status(403).send('Forbidden: credit is Owner/Manager only.')
      return
    }
    // Full-proc B+C reconciled: one active obligation per car per
    // paper kind (loan/insurance/vignette/visite) - a second would
    // show due twice and could be paid twice. Loan keeps B's code.
    if (await duplicatePaperObligation(supplier, resolved)) {
      res.status(409).send(resolved.kind === bookcarsTypes.RecurringObligationKind.Loan
        ? 'RECURRING_DUPLICATE_LOAN: This vehicle already has an active loan obligation. Edit that one instead of adding a second recurring payment.'
        : 'RECURRING_DUPLICATE_KIND: This vehicle already has an active obligation of this kind. Edit that one instead of adding a second - two would show due twice.')
      return
    }
    if (await duplicateCarCategory(supplier, resolved)) {
      res.status(409).send('RECURRING_DUPLICATE_CATEGORY: This vehicle already has an active recurring payment with this type. Edit that one instead of adding a second.')
      return
    }
    const row = await RecurringObligation.create({ ...resolved, supplier })
    await row.populate([{ path: 'car', select: 'name licensePlate' }, { path: 'category', select: 'name systemKey active superCategory' }])
    res.status(201).json({ ...row.toObject(), superCategory })
  } catch (err) {
    logger.error(`[recurringObligation.create] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid recurring obligation')
      return
    }
    const payload = normalizeRecurringObligationPayload(req.body as bookcarsTypes.UpsertRecurringObligationPayload)
    if (!payload) {
      res.status(400).send('Invalid recurring obligation')
      return
    }
    const row = await RecurringObligation.findOne({ _id: req.params.id, ...getScope(req) })
    if (!row) {
      res.sendStatus(404)
      return
    }
    if (!canSeeCarCredit(req)
      && ((row.autoSource && AUTO_PRIVATE_SOURCES.includes(row.autoSource))
        || row.kind === bookcarsTypes.RecurringObligationKind.Loan)) {
      res.status(403).send('Forbidden: credit and auto paper rows are Owner/Manager only.')
      return
    }
    const supplier = await resolveSupplierForCar(req, payload.car)
    if (!supplier || supplier !== row.supplier.toString()) {
      res.status(400).send('Invalid recurring obligation: the vehicle must belong to the same agency.')
      return
    }
    // 26 Dec 2026 - owner type resolution on update. Omitting the
    // category while the kind is unchanged keeps the current type
    // (a legacy client editing the amount must not strip GPS);
    // sending null re-resolves from kind.
    const currentCategoryId = row.category ? row.category.toString() : null
    const keepCurrentType = payload.category === undefined
      && !!currentCategoryId
      && (payload.kind === undefined || payload.kind === row.kind)
    const classification = await resolveRecurringClassification({
      supplierId: supplier,
      categoryId: keepCurrentType ? currentCategoryId : payload.category || null,
      kind: payload.kind,
      currentCategoryId,
    })
    if (!classification) {
      res.status(400).send('RECURRING_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    const resolved = {
      ...payload,
      kind: classification.kind,
      category: classification.categoryId || undefined,
      title: payload.title || classification.categoryName || classification.kind,
    }
    if (classification.systemKey === bookcarsTypes.MaintenanceExpenseType.Oil) {
      res.status(409).send(OIL_REFUSAL)
      return
    }
    if (!canSeeCarCredit(req)
      && bookcarsHelper.carExpenseSuperCategory({
        kind: resolved.kind, systemKey: classification.systemKey,
        categorySuperCategory: classification.superCategory,
      }) === bookcarsTypes.CarExpenseSuperCategory.Credit) {
      res.status(403).send('Forbidden: credit is Owner/Manager only.')
      return
    }
    if (await duplicateCarCategory(supplier, resolved, row._id.toString())) {
      res.status(409).send('RECURRING_DUPLICATE_CATEGORY: This vehicle already has an active recurring payment with this type. Edit that one instead of adding a second.')
      return
    }
    // Full-proc B: once a period is recorded, changing the anchor,
    // frequency, kind or vehicle orphans the paid period keys and
    // the same month becomes due again under a new key (double
    // pay). Amount/title/vendor stay editable; structure changes
    // need a new obligation (deactivate this one first).
    // Lazy convergence is not re-typing: a legacy paper obligation
    // (kind insurance, no category) gaining its system category on
    // an amount edit must not lock. Any other category change on a
    // paid obligation would rewrite its history: locked like kind.
    const categoryConverges = !row.category
      && resolved.kind === row.kind
      && !!classification.systemKey
    const structureChanged = resolved.kind !== row.kind
      || (!categoryConverges
        && String(resolved.category || '') !== String(row.category || ''))
      || payload.frequency !== row.frequency
      || (payload.frequencyMonths ?? null) !== (row.frequencyMonths ?? null)
      || String(payload.car || '') !== String(row.car || '')
      || payload.firstDueDate.getTime() !== new Date(row.firstDueDate).getTime()
    if (structureChanged) {
      const recordedPeriod = await MaintenanceExpense.exists({
        supplier: row.supplier, recurringKey: `obl:${row._id.toString()}`,
      })
      if (recordedPeriod) {
        res.status(409).send('RECURRING_STRUCTURE_LOCKED: This obligation already has recorded periods, so its vehicle, kind, frequency and first due date cannot change (paid periods would become due again). Deactivate it and add a new obligation instead.')
        return
      }
    }
    // Full-proc B+C reconciled: one active obligation per car per
    // paper kind (loan/insurance/vignette/visite) - a second would
    // show due twice and could be paid twice. Loan keeps B's code.
    if (await duplicatePaperObligation(supplier, resolved, row._id.toString())) {
      res.status(409).send(resolved.kind === bookcarsTypes.RecurringObligationKind.Loan
        ? 'RECURRING_DUPLICATE_LOAN: This vehicle already has an active loan obligation. Edit that one instead of adding a second recurring payment.'
        : 'RECURRING_DUPLICATE_KIND: This vehicle already has an active obligation of this kind. Edit that one instead of adding a second - two would show due twice.')
      return
    }
    Object.assign(row, { ...resolved, car: payload.car || undefined, category: resolved.category || undefined, frequencyMonths: payload.frequencyMonths || undefined, endDate: payload.endDate || undefined })
    await row.save()
    // Amount edited on an auto row writes back to the car field, so
    // the next car save syncs the same amount instead of clobbering
    // this edit with the stale car value.
    if (row.autoSource && row.car) {
      const amountField = {
        'car:insurance': 'insuranceAmount',
        'car:vignette': 'vignetteAmount',
        'car:visite': 'technicalInspectionAmount',
        'car:gps': 'gpsAmount',
      }[row.autoSource]
      if (amountField) {
        await Car.updateOne({ _id: row.car }, { $set: { [amountField]: row.amount } })
      } else if (row.autoSource === 'car:loan') {
        await Car.updateOne(
          { _id: row.car },
          { $set: { 'financing.instalmentAmount': row.amount } },
        )
      }
    }
    await row.populate([{ path: 'car', select: 'name licensePlate' }, { path: 'category', select: 'name systemKey active superCategory' }])
    res.json({
      ...row.toObject(),
      superCategory: bookcarsHelper.carExpenseSuperCategory({
        autoSource: row.autoSource, kind: row.kind,
        systemKey: classification.systemKey,
        categorySuperCategory: classification.superCategory,
      }),
    })
  } catch (err) {
    logger.error(`[recurringObligation.update] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

/** Deactivate (never hard-delete: period expenses keep their link). */
export const remove = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid recurring obligation')
      return
    }
    const row = await RecurringObligation.findOne({ _id: req.params.id, ...getScope(req) })
    if (!row) {
      res.sendStatus(404)
      return
    }
    if (!canSeeCarCredit(req)
      && ((row.autoSource && AUTO_PRIVATE_SOURCES.includes(row.autoSource))
        || row.kind === bookcarsTypes.RecurringObligationKind.Loan)) {
      res.status(403).send('Forbidden: credit and auto paper rows are Owner/Manager only.')
      return
    }
    row.active = false
    await row.save()
    res.json(row)
  } catch (err) {
    logger.error(`[recurringObligation.remove] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

export const due = async (req: Request, res: Response) => {
  try {
    const month = typeof req.query.month === 'string' && req.query.month ? req.query.month : currentMonthKey()
    if (!monthRange(month)) {
      res.status(400).send('Invalid month (expected YYYY-MM)')
      return
    }
    res.json({ month, items: await buildDueItems(req, month) })
  } catch (err) {
    logger.error(`[recurringObligation.due] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

export const recordPayment = async (req: Request, res: Response) => {
  try {
    const body = req.body as bookcarsTypes.RecordRecurringPaymentPayload
    const key = String(body?.key || '').trim()
    const period = String(body?.period || '').trim()
    const dueDate = new Date(body?.dueDate)
    const method = body?.method as bookcarsTypes.RentalPaymentMethod
    const date = body?.date ? new Date(body.date) : new Date()
    const reference = String(body?.reference || '').trim()
    const note = String(body?.note || '').trim()
    if (!key || !period || Number.isNaN(dueDate.getTime()) || Number.isNaN(date.getTime())
      || !Object.values(bookcarsTypes.RentalPaymentMethod).includes(method)
      || reference.length > 160 || note.length > 1000
      || (body?.amount !== undefined && (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0 || exceedsMoneyCeiling(body.amount, env.BASE_CURRENCY)))) {
      res.status(400).send('Invalid recurring payment')
      return
    }
    if (key.includes('-hint:')) {
      res.status(400).send('RECURRING_NEEDS_AMOUNT: Add the amount first (Add obligation), then record the payment.')
      return
    }
    const defs = await buildDefs(req)
    const def = defs.find((d) => d.key === key)
    // The selector that let a platform admin through the agency gate
    // must be the obligation's own agency, never another one.
    if (def && typeof body?.supplier === 'string' && body.supplier && body.supplier !== def.supplier) {
      res.status(400).send('RECURRING_WRONG_AGENCY: This payment belongs to another agency. Reload the list.')
      return
    }
    if (!def) {
      res.status(404).send('RECURRING_NOT_FOUND: This obligation no longer exists. Reload the list.')
      return
    }
    const paperKinds = [
      bookcarsTypes.RecurringObligationKind.Insurance,
      bookcarsTypes.RecurringObligationKind.Vignette,
      bookcarsTypes.RecurringObligationKind.Visite,
    ]
    const newExpiryDate = body?.newExpiryDate ? new Date(body.newExpiryDate) : undefined
    // GPS (Others, alert-only) also carries a car date to renew at
    // pay: without it a paid GPS keeps its expired date and the
    // weekly expiry reminder fires forever. Identity is the
    // autoSource, never the title/category name.
    const renewsCarDate = paperKinds.includes(def.kind) || def.autoSource === 'car:gps'
    if (newExpiryDate && (!renewsCarDate
      || Number.isNaN(newExpiryDate.getTime())
      || dayStart(newExpiryDate).getTime() <= dayStart(dueDate).getTime())) {
      res.status(400).send('RECURRING_INVALID_NEW_EXPIRY: The new paper expiry must be after the due date, and only papers carry one.')
      return
    }
    if (!isOccurrence(def.anchor, def.frequency, dueDate, period, { maxCount: def.maxCount, endDate: def.endDate, frequencyMonths: def.frequencyMonths })) {
      res.status(400).send('RECURRING_INVALID_PERIOD: This due date is not a period of this obligation. Reload the list.')
      return
    }
    const existing = await MaintenanceExpense.findOne({
      supplier: def.supplier, recurringKey: key, recurringPeriod: period,
    })
    let alreadyPaid = 0
    let paymentCount = 0
    let declaredPaid = 0
    if (existing) {
      const payments = await MaintenanceExpensePayment.find({ expense: existing._id }).select('amount reversedAt').lean()
      paymentCount = payments.length
      alreadyPaid = round2(payments.filter((p) => !p.reversedAt).reduce((s, p) => s + Number(p.amount || 0), 0))
      // Fix round 2: an adopted legacy partial may carry declared
      // paidAmount with no payment rows. It is real cover (the due
      // list reads it), so topping up must not demand it again.
      declaredPaid = round2(Number(existing.paidAmount || 0))
      alreadyPaid = Math.max(alreadyPaid, declaredPaid)
    }
    // One paid source (see buildDueItems): stored rows read their
    // period expense only; the derived loan reads legacy totals.
    let covered = alreadyPaid
    if (def.source === 'financing' && def.carId) {
      const occurrences = occurrencesBetween(def.anchor, def.frequency, dayStart(dueDate), dayStart(dueDate), { maxCount: def.maxCount, frequencyMonths: def.frequencyMonths })
      const paidByCar = await getFinancingPaidByCar([def.carId])
      covered = occurrences.length
        ? loanCoveredForOccurrence(occurrences[0].index, def.amount, paidByCar.get(def.carId) || 0)
        : 0
    }
    const periodAmount = existing ? Number(existing.amount || def.amount) : def.amount
    const remaining = round2(Math.max(0, periodAmount - covered))
    if (remaining <= 0.005) {
      res.status(409).send(`RECURRING_PERIOD_ALREADY_PAID: ${period} is already recorded as paid for this obligation. Reload the list — recording it again would double-post the cash flow.`)
      return
    }
    const amount = round2(body.amount !== undefined ? body.amount : remaining)
    // Amount is editable at pay (final model): a paper premium or
    // an Others bill that changed is paid at the real amount, the
    // period bill and the recurrent amount follow it. Credit is
    // the exception: the bank fixed the instalment, so paying
    // above it still refuses (edit the contract in car detail).
    if (def.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
      && amount > remaining + 0.005) {
      res.status(409).send(`RECURRING_OVERPAY: ${period} still owes ${remaining} ${env.BASE_CURRENCY.toUpperCase()}; recording ${amount} would overpay this instalment. If the instalment really changed, edit the credit in the car detail first.`)
      return
    }
    // Cash needs an open cash session BEFORE any record is created,
    // exactly like the expense-payment flow (no orphan unpaid bill).
    if (method === bookcarsTypes.RentalPaymentMethod.Cash) {
      const session = await CashSession.findOne({
        supplier: def.supplier,
        account: bookcarsTypes.CashAccountType.Cash,
        status: bookcarsTypes.CashSessionStatus.Open,
        currency: env.BASE_CURRENCY.toUpperCase(),
      }).select('_id').lean()
      if (!session) {
        res.status(409).send('EXPENSE_NO_CASH_SESSION: No cash session is open. Open a cash session first, then record the payment.')
        return
      }
    }
    let expense = existing
    if (!expense) {
      // 26 Dec 2026 - stamp the owner type on the period expense:
      // GPS money reports as GPS, never Other. A def without a
      // category (derived loan, legacy paper) resolves its kind's
      // system category now; an archived one never blocks the
      // payment - it just stays category-less for the backfill.
      let expenseCategory = def.categoryId
      let expenseType = def.categorySystemKey || expenseTypeForKind(def.kind)
      if (!expenseCategory) {
        const classification = await resolveRecurringClassification({
          supplierId: def.supplier,
          kind: def.kind,
        }).catch(() => null)
        if (classification?.categoryId) {
          expenseCategory = classification.categoryId
          expenseType = classification.systemKey || expenseType
        }
      }
      expense = new MaintenanceExpense({
        supplier: def.supplier,
        car: def.carId || undefined,
        date: dayStart(dueDate),
        type: expenseType,
        category: expenseCategory || undefined,
        // The bill for this period: at least what remains due, or the
        // actual amount when it changed (premium/instalment changed).
        amount: Math.max(periodAmount, alreadyPaid + amount),
        paidAmount: 0,
        vendor: def.vendor,
        note: note || `${def.title} — ${period}`,
        recurringKey: key,
        recurringPeriod: period,
        recurringObligation: def.obligationId || undefined,
        paperNewExpiryDate: newExpiryDate,
      })
      try {
        await expense.save()
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          res.status(409).send(`RECURRING_PERIOD_ALREADY_PAID: ${period} was just recorded for this obligation. Reload the list — recording it again would double-post the cash flow.`)
          return
        }
        throw err
      }
    } else {
      // 26 Dec audit - a period expense recorded before the one-list
      // merge (category-less) gains the obligation's type on top-up,
      // so GPS money stops reporting as Other. Convergence only:
      // amount/date/car are untouched.
      if (!expense.category && def.categoryId) {
        expense.category = new mongoose.Types.ObjectId(def.categoryId)
        if (expense.type === bookcarsTypes.MaintenanceExpenseType.Other
          && def.categorySystemKey) {
          expense.type = def.categorySystemKey
        }
        await expense.save()
      }
      if (newExpiryDate) {
        expense.paperNewExpiryDate = newExpiryDate
        await expense.save()
      }
      if (amount > expense.amount - alreadyPaid + 0.005) {
        // Actual amount grew (e.g. premium increase): raise the bill so
        // the payment never exceeds it (expense overpay cap).
        expense.amount = round2(alreadyPaid + amount)
        await expense.save()
      }
    }
    const payment = new MaintenanceExpensePayment({
      supplier: def.supplier,
      expense: expense._id,
      date,
      amount,
      currency: env.BASE_CURRENCY.toUpperCase(),
      method,
      reference: reference || undefined,
      note: note || `${def.title} — ${period}`,
      actor: req.user?._id,
      // Deterministic per attempt state: a double-tap replays/conflicts
      // on the unique index; a later top-up or a re-record after a
      // reversal has a different count/paid state, so it is a new key.
      idempotencyKey: `recurring:${key}:${period}:${paymentCount}:${alreadyPaid.toFixed(2)}`,
    })
    try {
      await payment.save()
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        res.status(409).send(`RECURRING_PERIOD_ALREADY_PAID: ${period} was just recorded for this obligation. Reload the list — recording it again would double-post the cash flow.`)
        return
      }
      throw err
    }
    const movementStatus = (req.user?.type === bookcarsTypes.UserType.Admin
      || req.user?.type === bookcarsTypes.UserType.Supplier
      || hasAgencyPermission(req.agency, AgencyPermission.ManageCash)) ? 'confirmed' : 'pending'
    if (isBankLikeExpenseMethod(method)) {
      await linkExpensePaymentToBank(payment, undefined, undefined, movementStatus)
    } else {
      await linkExpensePaymentToCash(payment, undefined, undefined, movementStatus)
    }
    const recomputedPaid = await recomputeExpensePaid(expense._id)
    if (declaredPaid > 0 && recomputedPaid < declaredPaid + amount - 0.005) {
      // Preserve the declared legacy part the payment-row sum
      // cannot see (see alreadyPaid above).
      await MaintenanceExpense.updateOne(
        { _id: expense._id },
        { $set: { paidAmount: round2(declaredPaid + amount) } },
      )
    }
    const remainingAfter = round2(Math.max(0, remaining - amount))
    // Paying a paper in full moves the car expiry (unblocks the
    // car) and re-anchors the next due; the paper FILE stays a
    // separate manual replace in car detail (Paper chip).
    const expiryToApply = newExpiryDate
      || (expense.paperNewExpiryDate ? new Date(expense.paperNewExpiryDate) : undefined)
    if (remainingAfter <= 0.005 && expiryToApply && def.carId
      && renewsCarDate) {
      const expiryField = def.autoSource === 'car:gps'
        ? 'gpsExpiryDate'
        : def.kind === bookcarsTypes.RecurringObligationKind.Insurance
          ? 'insuranceExpiryDate'
          : def.kind === bookcarsTypes.RecurringObligationKind.Vignette
            ? 'vignetteExpiryDate'
            : 'technicalInspectionExpiryDate'
      await Car.updateOne(
        { _id: def.carId },
        { $set: { [expiryField]: dayStart(expiryToApply) } },
      )
      const car = await Car.findById(def.carId)
      if (car) {
        await syncCarPaperObligations(car)
      }
    }
    // A changed amount at pay becomes the recurrent amount for the
    // next periods (paper/Others only; credit contract untouched),
    // written back to the car field for auto rows.
    if (def.obligationId
      && def.superCategory !== bookcarsTypes.CarExpenseSuperCategory.Credit
      && Math.abs(alreadyPaid + amount - def.amount) > 0.005
      && remainingAfter <= 0.005) {
      const newAmount = round2(alreadyPaid + amount)
      await RecurringObligation.updateOne(
        { _id: def.obligationId },
        { $set: { amount: newAmount } },
      )
      const amountField = def.autoSource === 'car:insurance'
        ? 'insuranceAmount'
        : def.autoSource === 'car:vignette'
          ? 'vignetteAmount'
          : def.autoSource === 'car:visite'
            ? 'technicalInspectionAmount'
            : def.autoSource === 'car:gps'
              ? 'gpsAmount'
              : null
      if (amountField && def.carId) {
        await Car.updateOne({ _id: def.carId }, { $set: { [amountField]: newAmount } })
      }
    }
    const updated = await MaintenanceExpense.findById(expense._id)
      .populate('car', 'name licensePlate').lean()
    res.status(201).json({ payment, expense: updated, period, remainingAfter })
  } catch (err) {
    logger.error(`[recurringObligation.recordPayment] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}

export const cashflow = async (req: Request, res: Response) => {
  try {
    const month = typeof req.query.month === 'string' && req.query.month ? req.query.month : currentMonthKey()
    const range = monthRange(month)
    if (!range) {
      res.status(400).send('Invalid month (expected YYYY-MM)')
      return
    }
    const scope = getScope(req)
    const supplierFilter = scope.supplier
      ? { supplier: new mongoose.Types.ObjectId(scope.supplier as string) }
      : {}
    const [incomeRows, paymentRows, untrackedRows, dueItems, agentRows, creditRefundRows] = await Promise.all([
      RentalPayment.aggregate<{ _id: string, total: number, refunded: number }>([
        {
          $match: {
            ...supplierFilter,
            date: { $gte: range.start, $lt: range.end },
            status: bookcarsTypes.RentalPaymentStatus.Posted,
            // Full-proc B: the summary is in base currency — foreign
            // legs must never sum 1:1 into MAD, and Adjustment
            // CREDITS (client-credit apply, breakdown carry-in) are
            // reclassified money already counted when first collected.
            // 25 Dec 2026 (maint money/dup P0): Adjustment rent /
            // chargeCash DEBITS are real refunds (manual refund,
            // overpaid-refund-done) and must count, or a refund
            // vanishes from income while the drawer drops. Deposit
            // debits stay excluded (breakdown carry-out is not money
            // out; deposits are never income), and the reversal pair
            // is Reversed, never Posted, so it cannot double-count.
            currency: env.BASE_CURRENCY.toUpperCase(),
            $or: [
              { source: { $ne: bookcarsTypes.RentalPaymentSource.Adjustment } },
              {
                source: bookcarsTypes.RentalPaymentSource.Adjustment,
                direction: bookcarsTypes.RentalPaymentDirection.Debit,
                purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentPurpose.ChargeCash] },
              },
            ],
          },
        },
        {
          $group: {
            _id: '$purpose',
            total: {
              $sum: {
                $cond: [
                  { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
                  { $multiply: ['$amount', -1] },
                  '$amount',
                ],
              },
            },
            refunded: {
              $sum: {
                $cond: [
                  { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
                  '$amount',
                  0,
                ],
              },
            },
          },
        },
      ]),
      MaintenanceExpensePayment.aggregate<{ _id: string, total: number }>([
        {
          $match: {
            ...supplierFilter,
            date: { $gte: range.start, $lt: range.end },
            reversedAt: { $in: [null, undefined] },
          },
        },
        {
          $lookup: {
            from: 'MaintenanceExpense',
            localField: 'expense',
            foreignField: '_id',
            as: 'expenseDoc',
          },
        },
        { $unwind: '$expenseDoc' },
        { $group: { _id: '$expenseDoc.type', total: { $sum: '$amount' } } },
      ]),
      // 25 Dec 2026 (maint money/dup P0): legacy untracked expenses
      // (paidAmount absent/null) read as 0 paid — the same reading
      // as reports and financingPaid. They used to count as fully
      // paid outs here, so an unpaid oil bill cut the month net by
      // its full amount with no cash leaving. The amount + count
      // are surfaced (untrackedOuts/untrackedCount) for backfill
      // visibility only; they never enter outs or net. New plain
      // expenses are created paidAmount:0, so this set only shrinks.
      MaintenanceExpense.aggregate<{ _id: null, total: number, count: number }>([
        {
          $match: {
            ...supplierFilter,
            date: { $gte: range.start, $lt: range.end },
            $expr: { $eq: [{ $ifNull: ['$paidAmount', null] }, null] },
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      buildDueItems(req, month),
      // Full-proc B: agent settlements and client-credit refunds are
      // real money out that no expense payment records — count them
      // in outs.other or net overstates the month by exactly them.
      AgentSettlement.aggregate<{ _id: null, total: number }>([
        { $match: { ...supplierFilter, confirmedAt: { $gte: range.start, $lt: range.end } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      ClientCredit.aggregate<{ _id: null, total: number }>([
        { $match: { ...supplierFilter, kind: 'refund', currency: env.BASE_CURRENCY.toUpperCase(), createdAt: { $gte: range.start, $lt: range.end } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
    ])
    const purposeTotal = (purpose: string): number => round2(Number(incomeRows.find((r) => r._id === purpose)?.total || 0))
    const rentIncome = purposeTotal(bookcarsTypes.RentalPaymentPurpose.Rent)
    const chargeIncome = purposeTotal(bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const depositsExcluded = purposeTotal(bookcarsTypes.RentalPaymentPurpose.Deposit)
    const outs = emptyOuts()
    for (const row of paymentRows) {
      outs[cashFlowGroupForExpenseType(row._id)] = round2(outs[cashFlowGroupForExpenseType(row._id)] + Number(row.total || 0))
    }
    const untrackedOuts = round2(Number(untrackedRows[0]?.total || 0))
    const untrackedCount = Number(untrackedRows[0]?.count || 0)
    const rentRefunded = round2(Number(incomeRows.find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.Rent)?.refunded || 0))
    outs.other = round2(outs.other + Number(agentRows[0]?.total || 0) + Number(creditRefundRows[0]?.total || 0))
    const outsTotal = round2(outs.loan + outs.insurance + outs.maintenance + outs.other)
    const income = round2(rentIncome + chargeIncome)
    // Advance-30 inbox items are visibility, not yet due unpaid.
    const dueUnpaid = dueItems.filter((i) => !i.needsAmount
      && i.remainingAmount > 0.005 && i.status !== 'upcoming')
    const summary: bookcarsTypes.CashFlowSummary = {
      month,
      currency: env.BASE_CURRENCY.toUpperCase(),
      income,
      rentIncome,
      chargeIncome,
      depositsExcluded,
      outs: { ...outs, total: outsTotal },
      untrackedOuts,
      untrackedCount,
      rentRefunded,
      net: round2(income - outsTotal),
      dueUnpaidTotal: round2(dueUnpaid.reduce((s, i) => s + i.remainingAmount, 0)),
      dueUnpaidCount: dueUnpaid.length,
    }
    res.json(summary)
  } catch (err) {
    logger.error(`[recurringObligation.cashflow] ${i18n.t('ERROR')}`, err)
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}
