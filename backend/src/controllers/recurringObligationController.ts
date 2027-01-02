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
  creditBalanceFor,
  currentMonthKey,
  expenseKindForObligation,
  identityKeyFor,
  scopeForCar,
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
import { parseLoanSchedulePdf, parseLoanScheduleText } from '../utils/loanScheduleImport'
import { buildLoanDetail } from '../utils/loanDetail'
import * as bookcarsHelper from ':bookcars-helper'
import { syncCarPaperObligations } from '../utils/carPaperObligations'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'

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
  // 27 Dec 2026 simple model read fields.
  scope: bookcarsTypes.ExpenseScope
  expenseKind: bookcarsTypes.ExpenseKind
  identity?: string
  document?: string
  paymentsCount?: number
  blocksCar: boolean
  active: boolean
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

const buildDefs = async (
  req: Request,
  options?: { includeInactive?: boolean },
): Promise<ObligationDef[]> => {
  const scope = getScope(req)
  const [obligations, cars] = await Promise.all([
    RecurringObligation.find(options?.includeInactive ? { ...scope } : { ...scope, active: true }).populate('car', 'name licensePlate deletedAt documents insuranceExpiryDate vignetteExpiryDate technicalInspectionExpiryDate financing').populate('category', 'name systemKey active superCategory').lean(),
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
    // Agency/manual paper carries its expiry+file on the obligation
    // itself (reminder-only); car paper keeps the car fields.
    const paperExpiryDate = paperExpiryRaw
      ? new Date(paperExpiryRaw)
      : (o.paperExpiryDate ? new Date(o.paperExpiryDate) : undefined)
    const anchorDay = dayStart(new Date(o.firstDueDate)).getTime()
    const paperFiled = (!!paperKind && !!paperExpiryDate
      && dayStart(paperExpiryDate).getTime() > anchorDay
      && (car?.documents || []).some((doc) => doc.kind === paperKind
        && doc.expiryDate
        && dayStart(new Date(doc.expiryDate)).getTime() > anchorDay))
      || (!car && superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper && !!o.document)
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
      maxCount: o.paymentsCount || undefined,
      source: 'obligation' as const,
      obligationId: o._id.toString(),
      autoSource: o.autoSource,
      superCategory,
      categorySuperCategory: category?.superCategory,
      autoDebit: o.autoSource === 'car:loan' ? !!car?.financing?.autoDebit : undefined,
      paperFiled: (paperKind || superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper) ? paperFiled : undefined,
      paperExpiryDate: superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper ? paperExpiryDate : undefined,
      scope: o.scope || scopeForCar(car?._id?.toString()),
      expenseKind: expenseKindForObligation({ expenseKind: o.expenseKind, superCategory }),
      identity: o.identity,
      document: o.document,
      paymentsCount: o.paymentsCount,
      // Agency paper reminds, never blocks. Only a car paper can
      // block its car (expiry state lives on the car).
      blocksCar: !!car && superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper,
      active: o.active !== false,
    }
  })
  const manualLoanCars = new Set(
    defs.filter((d) => d.kind === bookcarsTypes.RecurringObligationKind.Loan && d.carId).map((d) => d.carId),
  )
  // 28 Dec 2026 solve: a STOPPED car loan must not resurrect as
  // the derived financing def - the operator stopped it on purpose.
  if (!options?.includeInactive) {
    const stoppedLoans = await RecurringObligation.find({
      ...scope, active: false, kind: bookcarsTypes.RecurringObligationKind.Loan,
      car: { $ne: null },
    }).select('car').lean()
    for (const row of stoppedLoans) {
      if (row.car) {
        manualLoanCars.add(row.car.toString())
      }
    }
  }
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
      scope: bookcarsTypes.ExpenseScope.Car,
      expenseKind: bookcarsTypes.ExpenseKind.Credit,
      paymentsCount: f.firstDueDate && f.durationMonths ? f.durationMonths : undefined,
      blocksCar: false,
      active: true,
    })
  }
  // Server-side role gate: private credit/auto-paper rows never
  // leave the server for Mechanic/Accountant/staff callers.
  return canSeeCarCredit(req) ? defs : defs.filter((def) => !isPrivateDef(def))
}

/**
 * 27 Dec 2026 simple model read: `items` = To pay (viewed month +
 * advance-30 + overdue unpaid + unpaid one-off Fixed expenses);
 * `comingLater` = every active setup's next unpaid occurrence
 * beyond +30d (collapsed in UI), so a paper expiring in 8 months
 * is visible the day it is saved. Cash-flow dueUnpaid reads items
 * with includeOneOffs:false and excludes upcoming, unchanged.
 */
const buildDueItems = async (
  req: Request,
  month: string,
  options?: { includeOneOffs?: boolean },
): Promise<{ items: bookcarsTypes.RecurringDueItem[], comingLater: bookcarsTypes.RecurringDueItem[] }> => {
  const range = monthRange(month)
  if (!range) {
    return { items: [], comingLater: [] }
  }
  const scope = getScope(req)
  const defs = await buildDefs(req)
  const keys = defs.map((d) => d.key)
  const periodExpenses = keys.length
    ? await MaintenanceExpense.find({ ...scope, recurringKey: { $in: keys } })
      .select('recurringKey recurringPeriod amount paidAmount').lean()
    : []
  const expenseByPeriod = new Map(periodExpenses.map((e) => [`${e.recurringKey}|${e.recurringPeriod}`, e]))
  const paidTotalByKey = new Map<string, number>()
  for (const e of periodExpenses) {
    if (e.recurringKey) {
      paidTotalByKey.set(e.recurringKey, round2((paidTotalByKey.get(e.recurringKey) || 0) + Number(e.paidAmount || 0)))
    }
  }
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
  const comingLater: bookcarsTypes.RecurringDueItem[] = []
  const periodsByKey = new Map<string, Array<{ amount: number, paidAmount: number }>>()
  for (const e of periodExpenses) {
    if (e.recurringKey) {
      const rows = periodsByKey.get(e.recurringKey) || []
      rows.push({ amount: Number(e.amount || 0), paidAmount: Number(e.paidAmount || 0) })
      periodsByKey.set(e.recurringKey, rows)
    }
  }
  const balanceFor = (def: ObligationDef) => (def.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
    ? creditBalanceFor({
      amount: def.amount, anchor: def.anchor, frequency: def.frequency,
      frequencyMonths: def.frequencyMonths, endDate: def.endDate,
      paymentsCount: def.paymentsCount || def.maxCount,
      paidTotal: def.source === 'financing' && def.carId
        ? (financingPaid.get(def.carId) || 0) : (paidTotalByKey.get(def.key) || 0),
      periods: def.source === 'financing' ? undefined : (periodsByKey.get(def.key) || []),
    })
    : null)
  for (const def of defs) {
    // 28 Dec 2026 solve: occurrences run from the setup anchor,
    // not a 24-month lookback - an instalment older than that was
    // invisible in To pay while the credit balance still counted
    // it. The 200-item cap below keeps the oldest (most urgent).
    const defFrom = def.anchor < from ? def.anchor : from
    const occurrences = occurrencesBetween(def.anchor, def.frequency, defFrom, to, {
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
      // Advance-30 is unpaid visibility only: a paid advance occurrence must not leak into an unrelated (e.g. next-year) month view and shadow that month's unpaid occurrence.
      if (!inMonth && remainingAmount <= 0.005) {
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
        scope: def.scope,
        expenseKind: def.expenseKind,
        identity: def.identity,
        document: def.document,
        blocksCar: def.blocksCar,
        creditBalance: balanceFor(def)?.creditBalance ?? null,
        paymentsRemaining: balanceFor(def)?.paymentsRemaining ?? null,
      })
    }
    // Coming later: the next unpaid occurrence beyond advance-30.
    const laterFrom = new Date(advance30.getFullYear(), advance30.getMonth(), advance30.getDate() + 1)
    const laterTo = new Date(now.getFullYear() + 10, now.getMonth(), now.getDate())
    const laterOccurrences = occurrencesBetween(def.anchor, def.frequency, laterFrom, laterTo, {
      maxCount: def.maxCount, endDate: def.endDate, frequencyMonths: def.frequencyMonths,
    })
    for (const occ of laterOccurrences) {
      const expense = expenseByPeriod.get(`${def.key}|${occ.period}`)
      const paidAmount = round2(expense ? Number(expense.paidAmount || 0) : 0)
      const periodAmount = expense ? Number(expense.amount || def.amount) : def.amount
      const remainingAmount = round2(Math.max(0, periodAmount - paidAmount))
      if (remainingAmount <= 0.005) {
        continue
      }
      comingLater.push({
        key: def.key, kind: def.kind, category: def.categoryId || null,
        categoryName: def.categoryName, categorySystemKey: def.categorySystemKey,
        title: def.title, supplier: def.supplier,
        car: def.carId ? { _id: def.carId, name: def.carName || '', licensePlate: def.licensePlate } : null,
        vendor: def.vendor, frequency: def.frequency, frequencyMonths: def.frequencyMonths,
        dueDate: occ.dueDate, period: occ.period, amount: periodAmount,
        paidAmount, remainingAmount, status: 'upcoming', source: def.source,
        autoDebit: def.autoDebit, expenseId: expense?._id.toString(),
        superCategory: def.superCategory, autoSource: def.autoSource,
        paperFiled: def.paperFiled, paperExpiryDate: def.paperExpiryDate,
        scope: def.scope, expenseKind: def.expenseKind, identity: def.identity,
        document: def.document, blocksCar: def.blocksCar,
        creditBalance: balanceFor(def)?.creditBalance ?? null,
        paymentsRemaining: balanceFor(def)?.paymentsRemaining ?? null,
      })
      break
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
      const later = expiry > advance30
      if (!inMonth && !inAdvance && !overdueRecent && !later) {
        continue
      }
      // Auto paper hints are Owner/Manager only; GPS (Others) is not.
      if (!canSeeCarCredit(req) && paper.kind !== bookcarsTypes.RecurringObligationKind.Other) {
        continue
      }
      ;(later && !inMonth ? comingLater : items).push({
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
        scope: bookcarsTypes.ExpenseScope.Car,
        expenseKind: paper.kind === bookcarsTypes.RecurringObligationKind.Other
          ? bookcarsTypes.ExpenseKind.Recurrent : bookcarsTypes.ExpenseKind.Paper,
        blocksCar: paper.kind !== bookcarsTypes.RecurringObligationKind.Other,
      })
    }
  }
  // Unpaid one-off (Fixed) expenses belong in To pay too: saving a
  // one-off unpaid must never make it invisible. Period bills
  // (recurringKey set) already surface through their obligation;
  // legacy untracked rows (paidAmount null) stay out, as in
  // cash-flow. Pay door is the expense payments endpoint.
  if (options?.includeOneOffs !== false) {
    const oneOffs = await MaintenanceExpense.find({
      ...scope,
      // 28 Dec 2026 solve: a recorded unpaid bill never ages out
      // of To pay (the 24-month floor hid old Fixed bills).
      paidAmount: { $ne: null },
      $or: [{ recurringKey: null }, { recurringKey: { $exists: false } }],
    })
      .sort({ date: 1 })
      .limit(500)
      .populate('car', 'name licensePlate deletedAt')
      .populate('category', 'name systemKey superCategory')
      .lean()
    for (const e of oneOffs) {
      const paidAmount = round2(Number(e.paidAmount || 0))
      const remainingAmount = round2(Math.max(0, Number(e.amount || 0) - paidAmount))
      if (remainingAmount <= 0.005) {
        continue
      }
      const car = e.car as unknown as { _id: mongoose.Types.ObjectId, name?: string, licensePlate?: string, deletedAt?: Date | null } | null
      if (car?.deletedAt) {
        continue
      }
      const category = e.category as unknown as {
        _id: mongoose.Types.ObjectId, name?: string,
        systemKey?: bookcarsTypes.MaintenanceExpenseType,
        superCategory?: bookcarsTypes.CarExpenseSuperCategory,
      } | null
      const superCategory = bookcarsHelper.carExpenseSuperCategory({
        systemKey: category?.systemKey || e.type, categorySuperCategory: category?.superCategory,
      })
      if (!canSeeCarCredit(req) && superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit) {
        continue
      }
      const dueDate = dayStart(new Date(e.date))
      const item: bookcarsTypes.RecurringDueItem = {
        key: `exp:${e._id.toString()}`,
        kind: bookcarsTypes.RecurringObligationKind.Other,
        category: category?._id?.toString() || null,
        categoryName: category?.name,
        categorySystemKey: category?.systemKey || e.type,
        title: e.vendor || category?.name || e.type,
        supplier: e.supplier.toString(),
        car: car ? { _id: car._id.toString(), name: car.name || '', licensePlate: car.licensePlate } : null,
        vendor: e.vendor,
        frequency: bookcarsTypes.RecurringFrequency.Once,
        dueDate,
        period: periodKeyFor(dueDate, bookcarsTypes.RecurringFrequency.Monthly),
        amount: Number(e.amount || 0),
        paidAmount,
        remainingAmount,
        status: dueStatusFor(dueDate, remainingAmount, paidAmount, now),
        source: 'expense',
        expenseId: e._id.toString(),
        superCategory,
        scope: e.scope || scopeForCar(car?._id?.toString()),
        expenseKind: bookcarsTypes.ExpenseKind.Fixed,
        identity: e.identity,
        blocksCar: false,
      }
      const inMonth = dueDate >= range.start && dueDate < range.end
      if (inMonth || dueDate <= advance30) {
        items.push(item)
      } else {
        comingLater.push(item)
      }
    }
  }
  // 28 Dec 2026 solve: a deactivated setup's recorded unpaid
  // period bill stays in To pay (and payable) until settled -
  // stopping a rent must not make its last bill vanish. Only
  // recorded bills surface; no new occurrences are generated.
  {
    const inactiveDefs = (await buildDefs(req, { includeInactive: true }))
      .filter((def) => !def.active)
    if (inactiveDefs.length) {
      const inactiveKeys = inactiveDefs.map((d) => d.key)
      const bills = await MaintenanceExpense.find({
        ...scope,
        recurringKey: { $in: inactiveKeys },
        paidAmount: { $ne: null },
      }).select('recurringKey recurringPeriod amount paidAmount date').lean()
      const defByKey = new Map(inactiveDefs.map((d) => [d.key, d]))
      for (const bill of bills) {
        const def = bill.recurringKey ? defByKey.get(bill.recurringKey) : undefined
        if (!def || !bill.recurringPeriod) {
          continue
        }
        const paidAmount = round2(Number(bill.paidAmount || 0))
        const periodAmount = Number(bill.amount || def.amount)
        const remainingAmount = round2(Math.max(0, periodAmount - paidAmount))
        if (remainingAmount <= 0.005) {
          continue
        }
        const dueDate = dayStart(new Date(bill.date))
        items.push({
          key: def.key, kind: def.kind, category: def.categoryId || null,
          categoryName: def.categoryName, categorySystemKey: def.categorySystemKey,
          title: def.title, supplier: def.supplier,
          car: def.carId ? { _id: def.carId, name: def.carName || '', licensePlate: def.licensePlate } : null,
          vendor: def.vendor, frequency: def.frequency, frequencyMonths: def.frequencyMonths,
          dueDate, period: bill.recurringPeriod, amount: periodAmount,
          paidAmount, remainingAmount,
          status: dueStatusFor(dueDate, remainingAmount, paidAmount, now),
          source: def.source, autoDebit: def.autoDebit,
          expenseId: bill._id.toString(), superCategory: def.superCategory,
          autoSource: def.autoSource, paperFiled: def.paperFiled,
          paperExpiryDate: def.paperExpiryDate, scope: def.scope,
          expenseKind: def.expenseKind, identity: def.identity,
          document: def.document, blocksCar: false,
          creditBalance: null, paymentsRemaining: null,
        })
      }
    }
  }
  const byDue = (a: bookcarsTypes.RecurringDueItem, b: bookcarsTypes.RecurringDueItem) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()
  const sortedItems = items.sort(byDue).slice(0, 200)
  // A setup with an UNPAID period waiting in To pay must not also
  // list its next occurrence in Coming later (rent twice). A paid
  // in-month row must not hide the next cycle either: after
  // paying the patente, its renewal belongs in Coming later.
  const waitingKeys = new Set(
    sortedItems.filter((i) => i.remainingAmount > 0.005).map((i) => i.key),
  )
  return {
    items: sortedItems,
    comingLater: comingLater
      .filter((i) => !waitingKeys.has(i.key))
      .sort(byDue)
      .slice(0, 200),
  }
}

export const list = async (req: Request, res: Response) => {
  try {
    const rows = await RecurringObligation.find(getScope(req))
      .sort({ active: -1, firstDueDate: 1 })
      .populate('car', 'name licensePlate')
      .populate('category', 'name systemKey active superCategory')
      .lean()
    // Paid totals per obligation for credit balance + next due.
    const periodExpenses = rows.length
      ? await MaintenanceExpense.find({
        ...getScope(req),
        recurringKey: { $in: rows.map((r) => `obl:${r._id.toString()}`) },
      }).select('recurringKey recurringPeriod amount paidAmount').lean()
      : []
    const paidByPeriod = new Map(periodExpenses.map((e) => [`${e.recurringKey}|${e.recurringPeriod}`, e]))
    const paidTotalByKey = new Map<string, number>()
    for (const e of periodExpenses) {
      if (e.recurringKey) {
        paidTotalByKey.set(e.recurringKey, round2((paidTotalByKey.get(e.recurringKey) || 0) + Number(e.paidAmount || 0)))
      }
    }
    const visible = rows
      .map((row) => {
        const category = row.category as unknown as {
          systemKey?: bookcarsTypes.MaintenanceExpenseType,
          superCategory?: bookcarsTypes.CarExpenseSuperCategory,
        } | null
        const car = row.car as unknown as { _id: mongoose.Types.ObjectId } | null
        const superCategory = bookcarsHelper.carExpenseSuperCategory({
          autoSource: row.autoSource, kind: row.kind,
          systemKey: category?.systemKey, categorySuperCategory: category?.superCategory,
        })
        const balance = superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
          ? creditBalanceFor({
            amount: row.amount, anchor: new Date(row.firstDueDate),
            frequency: row.frequency, frequencyMonths: row.frequencyMonths,
            endDate: row.endDate, paymentsCount: row.paymentsCount,
            paidTotal: paidTotalByKey.get(`obl:${row._id.toString()}`) || 0,
            periods: periodExpenses
              .filter((e) => e.recurringKey === `obl:${row._id.toString()}`)
              .map((e) => ({ amount: Number(e.amount || 0), paidAmount: Number(e.paidAmount || 0) })),
          })
          : null
        // Earliest unpaid occurrence (overdue or future): the date
        // the setup group shows, however far out it is.
        let nextDueDate: Date | null = null
        if (row.active) {
          const anchor = new Date(row.firstDueDate)
          const from = new Date(anchor.getFullYear() - 1, anchor.getMonth(), 1)
          const to = new Date(new Date().getFullYear() + 10, 0, 1)
          for (const occ of occurrencesBetween(anchor, row.frequency, from, to, {
            maxCount: row.paymentsCount || undefined,
            endDate: row.endDate, frequencyMonths: row.frequencyMonths,
          })) {
            const e = paidByPeriod.get(`obl:${row._id.toString()}|${occ.period}`)
            const remaining = (e ? Number(e.amount || row.amount) : row.amount) - Number(e?.paidAmount || 0)
            if (remaining > 0.005) {
              nextDueDate = occ.dueDate
              break
            }
          }
        }
        return {
          ...row,
          superCategory,
          scope: row.scope || scopeForCar(car?._id?.toString()),
          expenseKind: expenseKindForObligation({ expenseKind: row.expenseKind, superCategory }),
          blocksCar: !!car && superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper,
          creditBalance: balance?.creditBalance ?? null,
          paymentsRemaining: balance?.paymentsRemaining ?? null,
          nextDueDate,
        }
      })
      .filter((row) => canSeeCarCredit(req)
        || (row.superCategory !== bookcarsTypes.CarExpenseSuperCategory.Credit
          && !(row.autoSource && AUTO_PRIVATE_SOURCES.includes(row.autoSource))))
    res.json(visible)
  } catch (err) {
    logger.error(`[recurringObligation.list] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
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
  const identity = strictText(payload.identity)
  const document = payload.document === null ? null : strictText(payload.document)
  const paperExpiryDate = payload.paperExpiryDate === undefined || payload.paperExpiryDate === null
    ? null
    : strictDate(payload.paperExpiryDate)
  const paymentsCount = payload.paymentsCount === undefined || payload.paymentsCount === null
    ? undefined
    : payload.paymentsCount
  // Simple door rhythm defaults: paper yearly, credit/recurrent
  // monthly. Legacy payloads must still name their frequency.
  const frequency = payload.frequency
    || (payload.expenseKind === bookcarsTypes.ExpenseKind.Paper
      ? bookcarsTypes.RecurringFrequency.Annual
      : payload.expenseKind
        ? bookcarsTypes.RecurringFrequency.Monthly
        : undefined)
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
    || identity === null || identity.length > 120
    || document === null && payload.document !== null && payload.document !== undefined
    || (document !== null && (document.length > 255 || document.includes('/') || document.includes('\\')))
    || (paperExpiryDate !== null && Number.isNaN(paperExpiryDate.getTime()))
    || (paymentsCount !== undefined
      && (!Number.isInteger(paymentsCount) || paymentsCount < 1 || paymentsCount > 600))
    || (payload.scope !== undefined
      && !Object.values(bookcarsTypes.ExpenseScope).includes(payload.scope))
    || (payload.expenseKind !== undefined
      && !Object.values(bookcarsTypes.ExpenseKind).includes(payload.expenseKind))
    || !frequency
    || !Object.values(bookcarsTypes.RecurringFrequency).includes(frequency)
    // Fixed (one-time) is a MaintenanceExpense, never an obligation.
    || frequency === bookcarsTypes.RecurringFrequency.Once
    // Custom step must be a whole 1-60 months; a named frequency
    // must not smuggle a step that later reads as custom.
    || frequencyMonthsFor(frequency, payload.frequencyMonths) === null
    || (frequency !== bookcarsTypes.RecurringFrequency.Custom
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
    frequency,
    frequencyMonths: frequency === bookcarsTypes.RecurringFrequency.Custom
      ? payload.frequencyMonths
      : undefined,
    firstDueDate,
    endDate,
    vendor: vendor || undefined,
    note: note || undefined,
    active: payload.active ?? true,
    scope: payload.scope || scopeForCar(carRaw === '' ? undefined : carRaw),
    expenseKind: payload.expenseKind,
    identity: identity || undefined,
    identityKey: identity ? identityKeyFor(identity) : undefined,
    paperExpiryDate: paperExpiryDate || undefined,
    document: document || undefined,
    paymentsCount,
    confirmDuplicate: payload.confirmDuplicate === true,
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
  payload: { car?: string, category?: string, active: boolean, identityKey?: string },
  excludeId?: string,
): Promise<boolean> => {
  if (!payload.active || !payload.car || !payload.category) {
    return false
  }
  const existing = await RecurringObligation.find({
    supplier,
    car: payload.car,
    category: payload.category,
    active: true,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('identityKey').lean()
  // Distinct identities are distinct setups (two GPS trackers);
  // the identity guard separately refuses the same one twice.
  return existing.some((row) => !(payload.identityKey && row.identityKey
    && row.identityKey !== payload.identityKey))
}

/**
 * Simple-door contract errors with stable codes (FE renders plain
 * sentences). Returns null when the payload may proceed; legacy
 * payloads (no expenseKind, no scope) are untouched.
 */
export const simpleDoorError = (body: bookcarsTypes.UpsertRecurringObligationPayload): string | null => {
  if (body?.expenseKind === bookcarsTypes.ExpenseKind.Fixed) {
    return 'EXPENSE_KIND_FIXED_USE_EXPENSE: Fixed is a one-time expense. Create it as an expense (POST /api/maintenance-expenses), not a recurrent setup.'
  }
  if (body?.expenseKind && !body?.scope) {
    return 'EXPENSE_SCOPE_REQUIRED: Choose whether this expense is for a car or for the agency.'
  }
  if (body?.scope === bookcarsTypes.ExpenseScope.Car && !body?.car) {
    return 'EXPENSE_SCOPE_MISMATCH: Scope is car but no car was chosen.'
  }
  if (body?.scope === bookcarsTypes.ExpenseScope.Agency && body?.car) {
    return 'EXPENSE_SCOPE_MISMATCH: Scope is agency but a car was chosen. Clear the car or choose car scope.'
  }
  return null
}

/** Chip vs stored supercategory must agree on the simple door. */
const expenseKindMismatch = (
  expenseKind: bookcarsTypes.ExpenseKind | undefined,
  superCategory: bookcarsTypes.CarExpenseSuperCategory,
): string | null => {
  if (!expenseKind) {
    return null
  }
  const wanted = expenseKind === bookcarsTypes.ExpenseKind.Paper
    ? bookcarsTypes.CarExpenseSuperCategory.Paper
    : expenseKind === bookcarsTypes.ExpenseKind.Credit
      ? bookcarsTypes.CarExpenseSuperCategory.Credit
      : bookcarsTypes.CarExpenseSuperCategory.Others
  return wanted === superCategory
    ? null
    : `EXPENSE_KIND_TYPE_MISMATCH: This type does not belong to ${expenseKind}. Pick a ${expenseKind} type or change the kind.`
}

/**
 * Duplicate identity (27 Dec 2026): same identity under the same
 * type + scope is one setup twice (same employee salary, same
 * lease, same loan) and is refused. Different identities coexist
 * (two salaries). Without identity, an identical agency setup
 * (type+title+amount+rhythm+first due) warns once and needs
 * confirmDuplicate - identical rent is usually a double entry,
 * occasionally a second real lease (then give it an identity).
 */
const duplicateIdentity = async (
  supplier: string,
  payload: {
    car?: string, category?: string, kind: bookcarsTypes.RecurringObligationKind,
    identityKey?: string, active: boolean,
  },
  excludeId?: string,
): Promise<boolean> => {
  if (!payload.active || !payload.identityKey) {
    return false
  }
  const existing = await RecurringObligation.findOne({
    supplier,
    identityKey: payload.identityKey,
    active: true,
    ...(payload.car ? { car: payload.car } : { $or: [{ car: null }, { car: { $exists: false } }] }),
    ...(payload.category ? { category: payload.category } : { kind: payload.kind }),
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('_id').lean()
  return !!existing
}

const identicalAgencySetup = async (
  supplier: string,
  payload: {
    car?: string, category?: string, kind: bookcarsTypes.RecurringObligationKind,
    title: string, amount: number, frequency: bookcarsTypes.RecurringFrequency,
    frequencyMonths?: number, firstDueDate: Date, identityKey?: string, active: boolean,
  },
  excludeId?: string,
): Promise<boolean> => {
  if (!payload.active || payload.car || payload.identityKey) {
    return false
  }
  const existing = await RecurringObligation.findOne({
    supplier,
    active: true,
    $or: [{ car: null }, { car: { $exists: false } }],
    ...(payload.category ? { category: payload.category } : { kind: payload.kind }),
    amount: payload.amount,
    frequency: payload.frequency,
    firstDueDate: payload.firstDueDate,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('title frequencyMonths').lean()
  return !!existing
    && identityKeyFor(existing.title) === identityKeyFor(payload.title)
    && (existing.frequencyMonths ?? null) === (payload.frequencyMonths ?? null)
}

export const create = async (req: Request, res: Response) => {
  try {
    const doorError = simpleDoorError(req.body as bookcarsTypes.UpsertRecurringObligationPayload)
    if (doorError) {
      res.status(400).send(doorError)
      return
    }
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
    const kindError = expenseKindMismatch(payload.expenseKind, superCategory)
    if (kindError) {
      res.status(400).send(kindError)
      return
    }
    // Credit on the simple door must name its end, or the balance
    // could never reach zero honestly.
    if (payload.expenseKind === bookcarsTypes.ExpenseKind.Credit
      && !payload.paymentsCount && !payload.endDate) {
      res.status(400).send('CREDIT_END_REQUIRED: A credit needs its number of payments or its end date, so the remaining balance is real.')
      return
    }
    if (await duplicateIdentity(supplier, resolved)) {
      res.status(409).send(`RECURRING_DUPLICATE_IDENTITY: An active ${resolved.title} setup with identity "${payload.identity}" already exists here. Edit that one, or give this a different identity.`)
      return
    }
    if (!payload.confirmDuplicate && await identicalAgencySetup(supplier, resolved)) {
      res.status(409).send('NATURAL_DUPLICATE_SUSPECTED: An identical agency setup already exists (same type, title, amount, rhythm and first due date). Record a second one only if it is a separate contract - give it an identity to tell them apart.')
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
    const { confirmDuplicate: _confirm, ...stored } = resolved
    const row = await RecurringObligation.create({ ...stored, supplier })
    await row.populate([{ path: 'car', select: 'name licensePlate' }, { path: 'category', select: 'name systemKey active superCategory' }])
    const balance = superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
      ? creditBalanceFor({
        amount: row.amount, anchor: new Date(row.firstDueDate), frequency: row.frequency,
        frequencyMonths: row.frequencyMonths, endDate: row.endDate,
        paymentsCount: row.paymentsCount, paidTotal: 0,
      })
      : null
    res.status(201).json({
      ...row.toObject(), superCategory,
      scope: row.scope || scopeForCar(payload.car),
      expenseKind: expenseKindForObligation({ expenseKind: row.expenseKind, superCategory }),
      blocksCar: !!payload.car && superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper,
      creditBalance: balance?.creditBalance ?? null,
      paymentsRemaining: balance?.paymentsRemaining ?? null,
    })
  } catch (err) {
    logger.error(`[recurringObligation.create] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid recurring obligation')
      return
    }
    const doorError = simpleDoorError(req.body as bookcarsTypes.UpsertRecurringObligationPayload)
    if (doorError) {
      res.status(400).send(doorError)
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
    const body = req.body as bookcarsTypes.UpsertRecurringObligationPayload
    const resolved = {
      ...payload,
      kind: classification.kind,
      category: classification.categoryId || undefined,
      title: payload.title || classification.categoryName || classification.kind,
      // Omitted simple fields keep their stored values; an explicit
      // null clears paperExpiry/document/paymentsCount.
      expenseKind: payload.expenseKind || row.expenseKind,
      identity: body.identity === undefined ? row.identity : payload.identity,
      identityKey: body.identity === undefined ? row.identityKey : payload.identityKey,
      paperExpiryDate: body.paperExpiryDate === undefined ? row.paperExpiryDate : payload.paperExpiryDate,
      document: body.document === undefined ? row.document : payload.document,
      paymentsCount: body.paymentsCount === undefined ? row.paymentsCount : payload.paymentsCount,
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
    const kindError = expenseKindMismatch(payload.expenseKind, superCategory)
    if (kindError) {
      res.status(400).send(kindError)
      return
    }
    if (payload.expenseKind === bookcarsTypes.ExpenseKind.Credit
      && !resolved.paymentsCount && !payload.endDate) {
      res.status(400).send('CREDIT_END_REQUIRED: A credit needs its number of payments or its end date, so the remaining balance is real.')
      return
    }
    if (await duplicateIdentity(supplier, resolved, row._id.toString())) {
      res.status(409).send(`RECURRING_DUPLICATE_IDENTITY: An active setup with identity "${resolved.identity}" already exists here. Edit that one, or give this a different identity.`)
      return
    }
    const identicalFieldsChanged = identityKeyFor(resolved.title) !== identityKeyFor(row.title)
      || resolved.amount !== row.amount
      || resolved.frequency !== row.frequency
      || (resolved.frequencyMonths ?? null) !== (row.frequencyMonths ?? null)
      || resolved.firstDueDate.getTime() !== new Date(row.firstDueDate).getTime()
      || String(resolved.category || '') !== String(row.category || '')
    if (identicalFieldsChanged && !payload.confirmDuplicate
      && await identicalAgencySetup(supplier, resolved, row._id.toString())) {
      res.status(409).send('NATURAL_DUPLICATE_SUSPECTED: An identical agency setup already exists (same type, title, amount, rhythm and first due date). Record a second one only if it is a separate contract - give it an identity to tell them apart.')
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
      || String(resolved.identityKey || '') !== String(row.identityKey || '')
      || (resolved.paymentsCount ?? null) !== (row.paymentsCount ?? null)
      // 28 Dec 2026 solve: endDate is structure like paymentsCount
      // - shrinking it after recorded periods silently truncated
      // the credit and made instalments vanish.
      || (payload.endDate ? dayStart(payload.endDate).getTime() : null)
        !== (row.endDate ? dayStart(new Date(row.endDate)).getTime() : null)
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
    const { confirmDuplicate: _confirmUpdate, ...storedUpdate } = resolved
    Object.assign(row, { ...storedUpdate, car: payload.car || undefined, category: resolved.category || undefined, frequencyMonths: payload.frequencyMonths || undefined, endDate: payload.endDate || undefined })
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
    // 28 Dec 2026 solve: the update response carries the same
    // balance/next-due truth as create+list, so an amount edit
    // never leaves the UI showing a stale or unknown balance.
    const updatePeriods = await MaintenanceExpense.find({
      supplier: row.supplier, recurringKey: `obl:${row._id.toString()}`,
    }).select('recurringPeriod amount paidAmount').lean()
    const updateBalance = superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
      ? creditBalanceFor({
        amount: row.amount, anchor: new Date(row.firstDueDate),
        frequency: row.frequency, frequencyMonths: row.frequencyMonths,
        endDate: row.endDate, paymentsCount: row.paymentsCount,
        paidTotal: updatePeriods.reduce((s, e) => s + Number(e.paidAmount || 0), 0),
        periods: updatePeriods.map((e) => ({
          amount: Number(e.amount || 0), paidAmount: Number(e.paidAmount || 0),
        })),
      })
      : null
    let updateNextDue: Date | null = null
    if (row.active) {
      const anchor = new Date(row.firstDueDate)
      const paidByPeriod = new Map(updatePeriods.map((e) => [e.recurringPeriod, e]))
      for (const occ of occurrencesBetween(
        anchor, row.frequency, anchor, new Date(new Date().getFullYear() + 10, 0, 1),
        { maxCount: row.paymentsCount || undefined, endDate: row.endDate, frequencyMonths: row.frequencyMonths },
      )) {
        const e = paidByPeriod.get(occ.period)
        if ((e ? Number(e.amount || row.amount) : row.amount) - Number(e?.paidAmount || 0) > 0.005) {
          updateNextDue = occ.dueDate
          break
        }
      }
    }
    res.json({
      ...row.toObject(),
      superCategory,
      scope: row.scope || scopeForCar(payload.car),
      expenseKind: expenseKindForObligation({ expenseKind: row.expenseKind, superCategory }),
      blocksCar: !!payload.car && superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper,
      creditBalance: updateBalance?.creditBalance ?? null,
      paymentsRemaining: updateBalance?.paymentsRemaining ?? null,
      nextDueDate: updateNextDue,
    })
  } catch (err) {
    logger.error(`[recurringObligation.update] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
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
    logger.error(`[recurringObligation.remove] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const due = async (req: Request, res: Response) => {
  try {
    const month = typeof req.query.month === 'string' && req.query.month ? req.query.month : currentMonthKey()
    if (!monthRange(month)) {
      res.status(400).send('Invalid month (expected YYYY-MM)')
      return
    }
    const { items, comingLater } = await buildDueItems(req, month)
    res.json({ month, items, comingLater })
  } catch (err) {
    logger.error(`[recurringObligation.due] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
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
    const defs = await buildDefs(req, { includeInactive: true })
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
    // Agency/manual Paper (custom category, kind 'other') renews
    // its own expiry/file on the obligation - reminder-only, it
    // never blocks a car or a booking.
    const isPaper = def.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
    const document = typeof body?.document === 'string' ? body.document.trim() : ''
    if (document && (!isPaper || document.length > 255 || document.includes('/') || document.includes('\\'))) {
      res.status(400).send('RECURRING_INVALID_DOCUMENT: Only a paper carries a filed document name.')
      return
    }
    if (newExpiryDate && (!(renewsCarDate || isPaper)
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
    // 28 Dec 2026 solve: a deactivated setup can settle its
    // recorded bill, never generate/pay a new period.
    if (!def.active && !existing) {
      res.status(409).send('RECURRING_INACTIVE: This setup is stopped. Only its recorded unpaid bill can still be paid - reactivate it to record new periods.')
      return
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
      // Custom agency-credit category (kind 'other') still reports
      // as a loan payment, never Other.
      if (def.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
        && expenseType === bookcarsTypes.MaintenanceExpenseType.Other) {
        expenseType = bookcarsTypes.MaintenanceExpenseType.LoanPayment
      }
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
        scope: def.scope,
        identity: def.identity,
        identityKey: def.identity ? identityKeyFor(def.identity) : undefined,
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
    if (remainingAfter <= 0.005 && def.obligationId && isPaper && !def.carId
      && (expiryToApply || document)) {
      await RecurringObligation.updateOne(
        { _id: def.obligationId },
        {
          $set: {
            ...(expiryToApply ? { paperExpiryDate: dayStart(expiryToApply) } : {}),
            ...(document ? { document } : {}),
          },
        },
      )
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
    logger.error(`[recurringObligation.recordPayment] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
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
      // dueUnpaid stays recurrent-only, exactly as before the
      // one-off/coming-later reads landed.
      buildDueItems(req, month, { includeOneOffs: false }).then((r) => r.items),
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
    logger.error(`[recurringObligation.cashflow] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Loan amortisation import PREVIEW (28 Dec 2026 prototype;
 * 29 Dec 2026: the bank PDF itself, or pasted table text).
 * Parses into review rows and returns them. Writes NOTHING — no
 * obligation, expense or payment is created from unreviewed rows,
 * ever. Saving reviewed rows is loanImportConfirm, owner-tapped.
 */
export const loanImportPreview = async (req: Request, res: Response) => {
  const file = (req as Request & { file?: { buffer: Buffer, originalname?: string } }).file
  if (file?.buffer?.length) {
    res.json(parseLoanSchedulePdf(file.buffer))
    return
  }
  const text = typeof req.body?.text === 'string' ? req.body.text : ''
  if (!text.trim() || text.length > 200000) {
    res.status(400).send('LOAN_IMPORT_NO_INPUT: Choose the bank PDF first, or paste the table text.')
    return
  }
  res.json(parseLoanScheduleText(text))
}

/**
 * Loan detail (29 Dec 2026, loan/import lane): Car-Pro shape in
 * plain words — next payment first, left-to-pay reconciled in one
 * line, schedule grouped paid/next/later. Read-only; paying stays
 * the one record-payment door. Credit terms are Owner/Manager
 * only (canSeeCarCredit), whatever the route gate allowed.
 */
export const loanDetail = async (req: Request, res: Response) => {
  try {
    if (!canSeeCarCredit(req)) {
      res.status(403).send('LOAN_DETAIL_FORBIDDEN: Loan details are for the owner and manager only.')
      return
    }
    const key = typeof req.query.key === 'string' ? req.query.key : ''
    if (!key) {
      res.status(400).send('LOAN_DETAIL_KEY_REQUIRED: Reload the list and open the loan again.')
      return
    }
    const defs = await buildDefs(req, { includeInactive: true })
    const def = defs.find((d) => d.key === key)
    if (!def || def.superCategory !== bookcarsTypes.CarExpenseSuperCategory.Credit) {
      res.status(404).send('LOAN_DETAIL_NOT_FOUND: This loan no longer exists. Reload the list.')
      return
    }
    const [periodExpenses, obligation, car] = await Promise.all([
      MaintenanceExpense.find({ supplier: def.supplier, recurringKey: key })
        .select('recurringPeriod amount paidAmount').lean(),
      def.obligationId
        ? RecurringObligation.findById(def.obligationId).select('loanSchedule').lean()
        : Promise.resolve(null),
      def.carId
        ? Car.findById(def.carId).select('name licensePlate image').lean()
        : Promise.resolve(null),
    ])
    const legacyPaidTotal = def.source === 'financing' && def.carId
      ? (await getFinancingPaidByCar([def.carId])).get(def.carId) || 0
      : undefined
    const detail: bookcarsTypes.LoanDetail = {
      key: def.key,
      title: def.title,
      supplier: def.supplier,
      car: def.carId
        ? {
          _id: def.carId,
          name: def.carName || car?.name || '',
          licensePlate: def.licensePlate || car?.licensePlate,
          // ONE cover photo, never the 4 angle slots on a money screen.
          image: (car as { image?: string } | null)?.image || undefined,
        }
        : null,
      vendor: def.vendor,
      identity: def.identity,
      active: def.active,
      source: def.source,
      autoDebit: def.autoDebit,
      ...buildLoanDetail({
        amount: def.amount,
        anchor: def.anchor,
        frequency: def.frequency,
        frequencyMonths: def.frequencyMonths,
        endDate: def.endDate,
        paymentsCount: def.paymentsCount || def.maxCount,
        periods: def.source === 'financing'
          ? undefined
          : periodExpenses
            .filter((e) => e.recurringPeriod)
            .map((e) => ({
              period: e.recurringPeriod as string,
              amount: Number(e.amount || 0),
              paidAmount: Number(e.paidAmount || 0),
            })),
        legacyPaidTotal,
        schedule: (obligation as { loanSchedule?: bookcarsTypes.LoanScheduleRow[] } | null)?.loanSchedule,
      }),
    }
    res.json(detail)
  } catch (err) {
    logger.error(`[recurringObligation.loanDetail] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Loan import CONFIRM (29 Dec 2026): saves ONLY the rows the owner
 * reviewed/edited in step 3 — never the raw preview. One loan per
 * car: an existing active loan refuses (409) instead of being
 * overwritten silently. Mark-past-paid records declared cover
 * (period expense paidAmount, NO payment row): the money left the
 * bank before GA, so no cash/bank journal movement is invented —
 * the same reading legacy declared partials already have.
 */
export const loanImportConfirm = async (req: Request, res: Response) => {
  try {
    if (!canSeeCarCredit(req)) {
      res.status(403).send('LOAN_IMPORT_FORBIDDEN: Importing a loan is for the owner and manager only.')
      return
    }
    const body = (req.body || {}) as bookcarsTypes.LoanImportConfirmPayload
    const carId = typeof body.car === 'string' ? body.car.trim() : ''
    const lender = strictText(body.lender)
    const reference = strictText(body.reference)
    const rowsIn = Array.isArray(body.rows) ? body.rows : []
    if (!carId || !mongoose.Types.ObjectId.isValid(carId)
      || lender === null || lender.length > 160
      || reference === null || reference.length > 120
      || rowsIn.length < 1 || rowsIn.length > 600) {
      res.status(400).send('LOAN_IMPORT_INVALID: Choose the vehicle and check the reviewed rows, then confirm again.')
      return
    }
    const rows: bookcarsTypes.LoanScheduleRow[] = []
    const seenPeriods = new Set<string>()
    for (const raw of rowsIn) {
      const dueDate = typeof raw?.dueDate === 'string' ? raw.dueDate.trim() : ''
      const parsed = new Date(`${dueDate}T12:00:00`)
      const instalment = typeof raw?.instalment === 'number' ? round2(raw.instalment) : NaN
      const principal = raw?.principal === undefined || raw?.principal === null
        ? undefined : round2(Number(raw.principal))
      const interest = raw?.interest === undefined || raw?.interest === null
        ? undefined : round2(Number(raw.interest))
      const balanceAfter = raw?.balanceAfter === undefined || raw?.balanceAfter === null
        ? undefined : round2(Number(raw.balanceAfter))
      const period = Number.isNaN(parsed.getTime())
        ? '' : periodKeyFor(parsed, bookcarsTypes.RecurringFrequency.Monthly)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !period || seenPeriods.has(period)
        || !(instalment > 0) || exceedsMoneyCeiling(instalment, env.BASE_CURRENCY)
        || (principal !== undefined && (!(principal >= 0) || !Number.isFinite(principal)))
        || (interest !== undefined && (!(interest >= 0) || !Number.isFinite(interest)))
        || (balanceAfter !== undefined && !Number.isFinite(balanceAfter))
        || (principal !== undefined && interest !== undefined
          && Math.abs(principal + interest - instalment) > 0.02)) {
        res.status(400).send(`LOAN_IMPORT_ROW_INVALID: Check the row for ${dueDate || '—'} — date, instalment, and capital + interest must add up to the instalment. Nothing was saved.`)
        return
      }
      seenPeriods.add(period)
      rows.push({
        dueDate,
        instalment,
        ...(principal !== undefined ? { principal } : {}),
        ...(interest !== undefined ? { interest } : {}),
        ...(balanceAfter !== undefined ? { balanceAfter } : {}),
      })
    }
    rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    const scope = getScope(req)
    const car = await Car.findOne({ _id: carId, ...scope, deletedAt: null })
    if (!car) {
      res.status(404).send('LOAN_IMPORT_CAR_NOT_FOUND: This vehicle no longer exists. Reload and choose again.')
      return
    }
    const supplierId = car.supplier.toString()
    if (typeof body.supplier === 'string' && body.supplier && body.supplier !== supplierId) {
      res.status(400).send('LOAN_IMPORT_WRONG_AGENCY: This vehicle belongs to another agency. Reload the list.')
      return
    }
    const existingLoan = await RecurringObligation.findOne({
      supplier: supplierId, car: car._id, active: true,
      kind: bookcarsTypes.RecurringObligationKind.Loan,
    }).select('_id title').lean()
    const financing = (car as { financing?: { type?: string, instalmentAmount?: number } }).financing
    if (existingLoan || (financing?.type && financing.type !== bookcarsTypes.CarFinancingType.Cash
      && Number(financing.instalmentAmount || 0) > 0)) {
      res.status(409).send('LOAN_IMPORT_EXISTS: This vehicle already has a loan. Open its loan details instead — importing would double it. Nothing was saved.')
      return
    }
    // Contract amount: the instalment the owner will actually pay
    // next (first future row), else the most common instalment.
    const today = dayStart(new Date())
    const firstFuture = rows.find((row) => new Date(`${row.dueDate}T12:00:00`) >= today)
    const counts = new Map<number, number>()
    for (const row of rows) counts.set(row.instalment, (counts.get(row.instalment) || 0) + 1)
    const commonAmount = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
    const amount = firstFuture?.instalment ?? commonAmount
    const firstDueDate = dayStart(new Date(`${rows[0].dueDate}T12:00:00`))
    const classification = await resolveRecurringClassification({
      supplierId,
      kind: bookcarsTypes.RecurringObligationKind.Loan,
    }).catch(() => null)
    const obligation = await RecurringObligation.create({
      supplier: supplierId,
      car: car._id,
      kind: bookcarsTypes.RecurringObligationKind.Loan,
      category: classification?.categoryId || undefined,
      title: car.name,
      amount,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      firstDueDate,
      endDate: dayStart(new Date(`${rows[rows.length - 1].dueDate}T12:00:00`)),
      vendor: lender || undefined,
      active: true,
      scope: bookcarsTypes.ExpenseScope.Car,
      expenseKind: bookcarsTypes.ExpenseKind.Credit,
      identity: reference || undefined,
      identityKey: reference ? identityKeyFor(reference) : undefined,
      paymentsCount: rows.length,
      loanSchedule: rows,
    } as never)
    // Car financing mirrors the reviewed terms so the car detail
    // and the auto-sync read the same loan (adoption keeps
    // paymentsCount + loanSchedule, amounts cannot drift).
    await Car.updateOne(
      { _id: car._id },
      {
        $set: {
          financing: {
            type: bookcarsTypes.CarFinancingType.Credit,
            lender: lender || undefined,
            instalmentAmount: amount,
            durationMonths: rows.length,
            firstDueDate,
            nextDueDate: firstFuture
              ? dayStart(new Date(`${firstFuture.dueDate}T12:00:00`)) : undefined,
          },
        },
      },
    )
    const freshCar = await Car.findById(car._id)
    if (freshCar) {
      await syncCarPaperObligations(freshCar)
    }
    let pastPaidCount = 0
    if (body.markPastPaid) {
      const key = `obl:${obligation._id.toString()}`
      for (const row of rows) {
        const due = dayStart(new Date(`${row.dueDate}T12:00:00`))
        if (due >= today) continue
        const period = periodKeyFor(due, bookcarsTypes.RecurringFrequency.Monthly)
        try {
          await MaintenanceExpense.create({
            supplier: supplierId,
            car: car._id,
            date: due,
            type: bookcarsTypes.MaintenanceExpenseType.LoanPayment,
            category: classification?.categoryId || undefined,
            amount: row.instalment,
            // Declared cover, no payment row: paid at the bank
            // before GA — no journal movement is invented.
            paidAmount: row.instalment,
            vendor: lender || undefined,
            note: `Imported loan schedule — paid before GA (${period})`,
            recurringKey: key,
            recurringPeriod: period,
            recurringObligation: obligation._id,
            scope: bookcarsTypes.ExpenseScope.Car,
            identity: reference || undefined,
            identityKey: reference ? identityKeyFor(reference) : undefined,
          } as never)
          pastPaidCount += 1
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err
        }
      }
    }
    res.status(201).json({
      obligationId: obligation._id.toString(),
      key: `obl:${obligation._id.toString()}`,
      instalments: rows.length,
      pastPaidCount,
      monthlyAmount: amount,
    })
  } catch (err) {
    logger.error(`[recurringObligation.loanImportConfirm] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
