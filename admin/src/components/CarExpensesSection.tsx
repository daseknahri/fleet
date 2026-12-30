import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import { strings as simpleStrings } from '@/lang/expense-simple'
import {
  EXPENSE_KINDS,
  ExpenseKind,
  RECURRING_FREQUENCIES,
  kindOfObligation,
  nextOccurrence,
  paymentsLeft,
  USUAL_TYPE_KEYS,
  categoryInScopeKind,
} from '@/utils/expenseSimple'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import {
  AddMaintenanceTypeDialog,
  MaintenanceTypeSelect,
  SUPER_CATEGORIES,
  superCategoryOfCategory,
} from '@/components/MaintenanceTypeSelect'
import { categoryDisplayLabel } from '@/utils/maintenanceTypes'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/recurring-obligations'
import CarMedia from '@/components/CarMedia'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import * as helper from '@/utils/helper'
import '@/assets/css/maintenance.css'

/**
 * THE proper place for expense setups (27 Dec 2026 dedup): the four
 * groups Paper / Credit / Recurrent / Fixed · one-time, shown in the
 * Expenses Cars tab (per car) and Agency tab (no car). No add button
 * here — the Expenses header holds the ONE "+ Add expense"; paying
 * stays in To pay. Edit/deactivate lives here, once per row.
 */

interface Props {
  /** Omit for agency expenses (no car). */
  car?: bookcarsTypes.Car
  supplier?: string
  canSeeCredit: boolean
  /** Mechanic (no recurrent read): Fixed group only. */
  fixedOnly?: boolean
}

const superLabel = (value: bookcarsTypes.CarExpenseSuperCategory): string => {
  switch (value) {
    case bookcarsTypes.CarExpenseSuperCategory.Paper: return strings.SUPER_PAPER
    case bookcarsTypes.CarExpenseSuperCategory.Credit: return strings.SUPER_CREDIT
    default: return strings.SUPER_OTHERS
  }
}

const systemLabel = (key: bookcarsTypes.MaintenanceExpenseType): string => {
  switch (key) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return strings.KIND_INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return strings.KIND_VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return strings.KIND_VISITE
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return strings.KIND_LOAN
    case bookcarsTypes.MaintenanceExpenseType.Oil: return maintenanceStrings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Rent: return strings.KIND_RENT
    case bookcarsTypes.MaintenanceExpenseType.Salaries: return strings.KIND_SALARIES
    case bookcarsTypes.MaintenanceExpenseType.Accounting: return strings.KIND_ACCOUNTING
    case bookcarsTypes.MaintenanceExpenseType.BankFees: return strings.KIND_BANK_FEES
    case bookcarsTypes.MaintenanceExpenseType.Agents: return strings.KIND_AGENTS
    case bookcarsTypes.MaintenanceExpenseType.Gps: return maintenanceStrings.GPS
    default: return maintenanceStrings.OTHER
  }
}

const kindForCategory = (
  category: bookcarsTypes.MaintenanceCategory,
): bookcarsTypes.RecurringObligationKind => {
  switch (category.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
      return bookcarsTypes.RecurringObligationKind.Insurance
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
      return bookcarsTypes.RecurringObligationKind.Vignette
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.RecurringObligationKind.Visite
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.RecurringObligationKind.Loan
    default:
      return bookcarsTypes.RecurringObligationKind.Other
  }
}

const obligationSuper = (
  obligation: bookcarsTypes.RecurringObligation,
): bookcarsTypes.CarExpenseSuperCategory => {
  if (obligation.superCategory) {
return obligation.superCategory
}
  if (obligation.autoSource === 'car:loan' || obligation.kind === bookcarsTypes.RecurringObligationKind.Loan) {
    return bookcarsTypes.CarExpenseSuperCategory.Credit
  }
  if (obligation.autoSource && obligation.autoSource !== 'car:gps') {
    return bookcarsTypes.CarExpenseSuperCategory.Paper
  }
  if ([
    bookcarsTypes.RecurringObligationKind.Insurance,
    bookcarsTypes.RecurringObligationKind.Vignette,
    bookcarsTypes.RecurringObligationKind.Visite,
    bookcarsTypes.RecurringObligationKind.Tax,
  ].includes(obligation.kind)) {
    return bookcarsTypes.CarExpenseSuperCategory.Paper
  }
  if (typeof obligation.category === 'object' && obligation.category) {
    return superCategoryOfCategory(obligation.category)
  }
  return bookcarsTypes.CarExpenseSuperCategory.Others
}

const frequencyLabel = (frequency: bookcarsTypes.RecurringFrequency, customMonths?: number): string => {
  switch (frequency) {
    case bookcarsTypes.RecurringFrequency.Once: return simpleStrings.KIND_FIXED
    case bookcarsTypes.RecurringFrequency.Quarterly: return strings.FREQ_QUARTERLY
    case bookcarsTypes.RecurringFrequency.Semiannual: return strings.FREQ_SEMIANNUAL
    case bookcarsTypes.RecurringFrequency.Annual: return strings.FREQ_ANNUAL
    case bookcarsTypes.RecurringFrequency.Custom:
      return customMonths
        ? strings.FREQ_EVERY_MONTHS.replace('{count}', String(customMonths))
        : strings.FREQ_CUSTOM
    default: return strings.FREQ_MONTHLY
  }
}

interface ExpenseForm {
  id?: string
  superCategory: bookcarsTypes.CarExpenseSuperCategory
  category: string
  kind: bookcarsTypes.RecurringObligationKind | ''
  title: string
  amount: string
  frequency: bookcarsTypes.RecurringFrequency | ''
  frequencyMonths: string
  firstDueDate: string
  vendor: string
}

const emptyForm = (superCategory: bookcarsTypes.CarExpenseSuperCategory): ExpenseForm => ({
  superCategory,
  category: '',
  kind: '',
  title: '',
  amount: '',
  frequency: '',
  frequencyMonths: '',
  firstDueDate: '',
  vendor: '',
})

const CarExpensesSection = ({ car, supplier, canSeeCredit, fixedOnly }: Props) => {
  const [obligations, setObligations] = useState<bookcarsTypes.RecurringObligation[]>([])
  const [oneOffs, setOneOffs] = useState<bookcarsTypes.MaintenanceExpense[]>([])
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<{ severity: 'success' | 'error', text: string } | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [stopTarget, setStopTarget] = useState<bookcarsTypes.RecurringObligation | null>(null)
  const [form, setForm] = useState<ExpenseForm>(emptyForm(bookcarsTypes.CarExpenseSuperCategory.Others))
  const [addTypeOpen, setAddTypeOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [rows, categoryRows, expenseRows] = await Promise.all([
        RecurringObligationService.list(),
        MaintenanceCategoryService.list().catch(() => []),
        // Fixed · one-time rows for this car (period bills excluded:
        // they belong to the due list, not a second group).
        MaintenanceExpenseService.listAll(car?._id ? { car: car._id } : {}).catch(() => []),
      ])
      const rowCarId = (row: { car?: string | { _id?: string } | null }) => (
        typeof row.car === 'string' ? row.car : row.car?._id
      )
      setOneOffs((expenseRows || []).filter((row) => (
        !row.recurringKey && rowCarId(row) === car?._id
      )).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 20))
      setObligations((rows || []).filter((row) => (
        row.active && rowCarId(row) === car?._id
      )))
      setCategories(categoryRows || [])
    } catch {
      setNotice({ severity: 'error', text: strings.LOAD_ERROR })
    } finally {
      setLoading(false)
    }
  }, [car?._id])

  useEffect(() => {
 void load() 
}, [load])

  const visibleSupers = SUPER_CATEGORIES.filter((value) => (
    canSeeCredit || value !== bookcarsTypes.CarExpenseSuperCategory.Credit
  ))
  // Same four groups as everywhere: Paper / Credit / Recurrent /
  // Fixed · one-time. Credit absent for credit-stripped roles.
  const visibleKinds = EXPENSE_KINDS.filter((value) => (canSeeCredit || value !== 'credit') && (!fixedOnly || value === 'fixed'))
  const kindGroupLabel = (value: ExpenseKind): string => {
    switch (value) {
      case 'paper': return simpleStrings.KIND_PAPER
      case 'credit': return simpleStrings.KIND_CREDIT
      case 'recurrent': return simpleStrings.KIND_RECURRENT
      default: return simpleStrings.KIND_FIXED
    }
  }

  const openEdit = (obligation: bookcarsTypes.RecurringObligation) => {
    setForm({
      id: obligation._id,
      superCategory: obligationSuper(obligation),
      category: typeof obligation.category === 'string'
        ? obligation.category
        : obligation.category?._id || '',
      kind: obligation.kind,
      title: obligation.title,
      amount: String(obligation.amount),
      frequency: obligation.frequency,
      frequencyMonths: obligation.frequencyMonths ? String(obligation.frequencyMonths) : '',
      firstDueDate: new Date(obligation.firstDueDate).toISOString().slice(0, 10),
      vendor: obligation.vendor || '',
    })
    setFormOpen(true)
  }

  const save = async () => {
    if (savingRef.current) {
return
}
    const customMonths = form.frequency === bookcarsTypes.RecurringFrequency.Custom
      ? Number(form.frequencyMonths)
      : undefined
    if (!form.kind || !isMoneyValue(form.amount) || !form.frequency || !form.firstDueDate
      || (form.frequency === bookcarsTypes.RecurringFrequency.Custom
        && (!Number.isInteger(customMonths) || (customMonths as number) < 1 || (customMonths as number) > 60))) {
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
      return
    }
    const payload: bookcarsTypes.UpsertRecurringObligationPayload = {
      supplier,
      car: car?._id,
      kind: form.kind,
      category: form.category || null,
      title: form.title.trim() || undefined,
      amount: Number(form.amount),
      frequency: form.frequency,
      frequencyMonths: customMonths,
      firstDueDate: new Date(`${form.firstDueDate}T12:00:00`),
      vendor: form.vendor.trim() || undefined,
      active: true,
    }
    savingRef.current = true
    setSaving(true)
    try {
      if (form.id) {
        await RecurringObligationService.update(form.id, payload)
      } else {
        await RecurringObligationService.create(payload)
      }
      setFormOpen(false)
      await load()
    } catch (error) {
      setNotice({ severity: 'error', text: helper.getErrorMessage(error, strings.SAVE_ERROR) })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const stop = async (obligation: bookcarsTypes.RecurringObligation) => {
    if (!obligation._id || savingRef.current) {
return
}
    savingRef.current = true
    setSaving(true)
    try {
      await RecurringObligationService.deactivate(obligation._id)
      await load()
    } catch (error) {
      setNotice({ severity: 'error', text: helper.getErrorMessage(error, strings.SAVE_ERROR) })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // Scope x kind (28 Dec): this section is one scope (car or
  // agency); Others here is the recurrent obligation door.
  const sectionScope = car ? 'car' : 'agency'
  const sectionKind: ExpenseKind = form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
    ? 'paper'
    : form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit ? 'credit' : 'recurrent'
  const usualKeys = USUAL_TYPE_KEYS[sectionScope][sectionKind]
  const pickerCategories = categories.filter((category) => (
    (categoryInScopeKind(category, sectionScope, sectionKind)
      && superCategoryOfCategory(category) === form.superCategory)
    || category._id === form.category
  ))

  return (
    <section aria-label={car ? strings.CAR_EXPENSES : simpleStrings.AGENCY_EXPENSES}>
      {notice && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      {visibleKinds.map((groupKind) => {
        const rows = groupKind === 'fixed'
          ? []
          : obligations.filter((row) => kindOfObligation(row) === groupKind)
        const fixedRows = groupKind === 'fixed' ? oneOffs : []
        return (
          <div key={groupKind} className="agency-maintenance__group">
            <div className="agency-maintenance__group-heading">
              <Typography component="h4">{kindGroupLabel(groupKind)}</Typography>
            </div>
            {!loading && rows.length === 0 && fixedRows.length === 0 && (
              <p className="agency-maintenance__hint">{simpleStrings.NO_EXPENSES_GROUP}</p>
            )}
            {rows.map((obligation) => {
              const next = obligation.nextDueDate
                ? new Date(obligation.nextDueDate)
                : nextOccurrence(
                  obligation.firstDueDate, obligation.frequency,
                  obligation.frequencyMonths, new Date(), obligation.endDate,
                )
              const left = groupKind === 'credit'
                ? obligation.paymentsRemaining
                  ?? paymentsLeft(obligation.firstDueDate, obligation.frequency, obligation.frequencyMonths, obligation.endDate, new Date())
                : null
              return (
                <div key={obligation._id} className="agency-maintenance__expense-row">
                  <div>
                    <strong>{obligation.title}</strong>
                    <div>
                      {formatAmount(obligation.amount)}
                      {' · '}{frequencyLabel(obligation.frequency, obligation.frequencyMonths)}
                      {next ? <> {' · '}{simpleStrings.NEXT_DUE.replace('{date}', formatDate(next))}</> : ''}
                      {groupKind === 'credit' && (typeof obligation.creditBalance === 'number'
                        ? <> {' · '}{simpleStrings.CREDIT_BALANCE.replace('{amount}', formatAmount(obligation.creditBalance))}</>
                        : <> {' · '}{simpleStrings.CREDIT_END_NOT_SET}</>)}
                      {left !== null && left !== undefined ? <> {' · '}{simpleStrings.PAYMENTS_LEFT.replace('{count}', String(left))}</> : ''}
                      {obligation.identity ? ` · ${obligation.identity}` : obligation.vendor ? ` · ${obligation.vendor}` : ''}
                    </div>
                  </div>
                  <span>
                    <Button className="agency-maintenance__recurring-action" onClick={() => openEdit(obligation)}>
                      {strings.EDIT}
                    </Button>
                    <Button
                      className="agency-maintenance__recurring-action"
                      color="error"
                      disabled={saving}
                      onClick={() => setStopTarget(obligation)}
                    >
                      {strings.DEACTIVATE}
                    </Button>
                  </span>
                </div>
              )
            })}
            {groupKind === 'paper' && car && (
              <CarMedia car={car} section="documents" filesOnly />
            )}
            {fixedRows.map((expense) => (
              <div key={expense._id} className="agency-maintenance__expense-row">
                <div>
                  <strong>{typeof expense.category === 'object' && expense.category
                    ? categoryDisplayLabel(expense.category, systemLabel)
                    : systemLabel(expense.type)}</strong>
                  <div>
                    {formatAmount(expense.amount)}
                    {' · '}{formatDate(expense.date)}
                    {expense.vendor ? ` · ${expense.vendor}` : ''}
                    {' · '}{(expense.paidAmount ?? 0) >= expense.amount
                      ? maintenanceStrings.PAID
                      : maintenanceStrings.UNPAID}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      })}

      <Dialog open={!!stopTarget} onClose={() => !saving && setStopTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>{stopTarget ? strings.STOP_TITLE.replace('{title}', stopTarget.title) : ''}</DialogTitle>
        <DialogContent><p>{strings.DEACTIVATE_CONFIRM}</p></DialogContent>
        <DialogActions>
          <Button onClick={() => setStopTarget(null)} disabled={saving} sx={{ minHeight: 44 }}>{strings.CANCEL}</Button>
          <Button color="error" variant="contained" disabled={saving} sx={{ minHeight: 44 }} onClick={() => { if (stopTarget) { void stop(stopTarget); setStopTarget(null) } }}>{strings.DEACTIVATE}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={formOpen} onClose={() => !saving && setFormOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{form.id ? strings.FORM_TITLE_EDIT : strings.ADD_CAR_EXPENSE}</DialogTitle>
        <DialogContent className="agency-maintenance__form">
          {notice?.severity === 'error' && <Alert severity="error">{notice.text}</Alert>}
          <TextField
            select
            required
            label={maintenanceStrings.SUPER_CATEGORY}
            value={form.superCategory}
            onChange={(event) => setForm({
              ...emptyForm(event.target.value as bookcarsTypes.CarExpenseSuperCategory),
              id: form.id,
            })}
          >
            {visibleSupers.map((value) => (
              <MenuItem key={value} value={value}>{superLabel(value)}</MenuItem>
            ))}
          </TextField>
          <MaintenanceTypeSelect
            categories={pickerCategories}
            value={form.category ? `cat:${form.category}` : form.kind ? `kind:${form.kind}` : ''}
            onSelect={(value) => {
              if (value.startsWith('cat:')) {
                const category = categories.find((row) => row._id === value.slice(4))
                if (!category) {
return
}
                setForm({
                  ...form,
                  category: category._id || '',
                  kind: kindForCategory(category),
                  title: form.title || `${categoryDisplayLabel(category, systemLabel)}${car ? ` ${car.name}` : ''}`,
                })
                return
              }
              const kind = value.slice(5) as bookcarsTypes.RecurringObligationKind
              setForm({ ...form, category: '', kind })
            }}
            usualSystemKeys={usualKeys}
            specials={form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
              ? [{ value: 'kind:tax', label: strings.KIND_TAX }]
              : []}
            systemLabel={systemLabel}
            label={strings.FIELD_KIND}
            required
            canManageTypes={false}
            onAddType={() => setAddTypeOpen(true)}
          />
          <TextField
            label={strings.FIELD_TITLE}
            value={form.title}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
          <TextField
            required
            label={strings.FIELD_AMOUNT}
            type="number"
            value={form.amount}
            onChange={(event) => setForm({ ...form, amount: event.target.value })}
            slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
          />
          <TextField
            select
            required
            label={strings.FIELD_FREQUENCY}
            value={form.frequency}
            onChange={(event) => setForm({ ...form, frequency: event.target.value as bookcarsTypes.RecurringFrequency })}
          >
            <MenuItem value="" disabled>{strings.CHOOSE}</MenuItem>
            {RECURRING_FREQUENCIES.map((frequency) => (
              <MenuItem key={frequency} value={frequency}>{frequencyLabel(frequency)}</MenuItem>
            ))}
          </TextField>
          {form.frequency === bookcarsTypes.RecurringFrequency.Custom && (
            <TextField
              required
              label={strings.FIELD_FREQUENCY_MONTHS}
              type="number"
              value={form.frequencyMonths}
              onChange={(event) => setForm({ ...form, frequencyMonths: event.target.value })}
              slotProps={{ htmlInput: { min: 1, max: 60, step: 1, inputMode: 'numeric', dir: 'ltr' } }}
            />
          )}
          <TextField
            required
            label={strings.FIELD_FIRST_DUE}
            type="date"
            value={form.firstDueDate}
            onChange={(event) => setForm({ ...form, firstDueDate: event.target.value })}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            label={strings.FIELD_VENDOR}
            value={form.vendor}
            onChange={(event) => setForm({ ...form, vendor: event.target.value })}
          />
        </DialogContent>
        <DialogActions className="agency-maintenance__dialog-actions">
          <Button onClick={() => setFormOpen(false)} disabled={saving}>{strings.CANCEL}</Button>
          <Button variant="contained" onClick={() => void save()} disabled={saving}>{strings.SAVE}</Button>
        </DialogActions>
      </Dialog>

      <AddMaintenanceTypeDialog
        open={addTypeOpen}
        categories={categories.filter((category) => (
          categoryInScopeKind(category, sectionScope, sectionKind)
        ))}
        systemLabel={systemLabel}
        supplier={supplier}
        defaultSuperCategory={form.superCategory}
        scope={car ? bookcarsTypes.ExpenseScope.Car : bookcarsTypes.ExpenseScope.Agency}
        onClose={() => setAddTypeOpen(false)}
        onCreated={(category) => {
          setCategories((rows) => [...rows, category])
          setAddTypeOpen(false)
          setForm({
            ...form,
            category: category._id || '',
            kind: kindForCategory(category),
            superCategory: superCategoryOfCategory(category),
            title: form.title || `${category.name}${car ? ` ${car.name}` : ''}`,
          })
        }}
        onUseExisting={(category) => {
          setAddTypeOpen(false)
          setForm({
            ...form,
            category: category._id || '',
            kind: kindForCategory(category),
            superCategory: superCategoryOfCategory(category),
          })
        }}
      />
    </section>
  )
}

export default CarExpensesSection
