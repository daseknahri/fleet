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
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import { Link } from 'react-router-dom'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import AddExpenseWizard, { AddExpenseInitial } from '@/components/AddExpenseWizard'
import { strings as simpleStrings } from '@/lang/expense-simple'
import {
  EXPENSE_KINDS,
  ExpenseKind,
  RECURRING_FREQUENCIES,
  kindOfObligation,
  nextOccurrence,
  paymentsLeft,
} from '@/utils/expenseSimple'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import {
  AddMaintenanceTypeDialog,
  MaintenanceTypeSelect,
  ManageMaintenanceTypesDialog,
  SUPER_CATEGORIES,
  superCategoryOfCategory,
} from '@/components/MaintenanceTypeSelect'
import { categoryDisplayLabel } from '@/utils/maintenanceTypes'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/recurring-obligations'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import * as helper from '@/utils/helper'
import '@/assets/css/maintenance.css'

/**
 * Car detail is the editing home for this car's recurrent expenses:
 * exactly Paper / Credit / Others, subcategories from the one owner
 * Type list, each row linked to this one car. Paying stays in the
 * Due list (method chosen at pay). Oil sits under Others as a link
 * to Maintenance — never a duplicate recurrent bill.
 */

interface Props {
  car: bookcarsTypes.Car
  supplier?: string
  canSeeCredit: boolean
  /** After car create: prompt to add papers / credit / oil. */
  setupPrompt?: boolean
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

const CarExpensesSection = ({ car, supplier, canSeeCredit, setupPrompt }: Props) => {
  const [obligations, setObligations] = useState<bookcarsTypes.RecurringObligation[]>([])
  const [oneOffs, setOneOffs] = useState<bookcarsTypes.MaintenanceExpense[]>([])
  const [wizardInitial, setWizardInitial] = useState<AddExpenseInitial | null>(null)
  const [setupDismissed, setSetupDismissed] = useState(false)
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<{ severity: 'success' | 'error', text: string } | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<ExpenseForm>(emptyForm(bookcarsTypes.CarExpenseSuperCategory.Others))
  const [addTypeOpen, setAddTypeOpen] = useState(false)
  const [manageTypesOpen, setManageTypesOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const agencyPermissions = useAgencyPermissions()
  const canManageTypes = !!agencyPermissions?.loaded
    && agencyPermissions.can(AgencyPermission.ManageExpenseCategories)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [rows, categoryRows, expenseRows] = await Promise.all([
        RecurringObligationService.list(),
        MaintenanceCategoryService.list().catch(() => []),
        // Fixed · one-time rows for this car (period bills excluded:
        // they belong to the due list, not a second group).
        MaintenanceExpenseService.list().catch(() => []),
      ])
      setOneOffs((expenseRows || []).filter((row) => (
        !row.recurringKey
        && (typeof row.car === 'string' ? row.car : row.car?._id) === car._id
      )))
      setObligations((rows || []).filter((row) => (
        row.active
        && (typeof row.car === 'string' ? row.car : row.car?._id) === car._id
      )))
      setCategories(categoryRows || [])
    } catch {
      setNotice({ severity: 'error', text: strings.LOAD_ERROR })
    } finally {
      setLoading(false)
    }
  }, [car._id])

  useEffect(() => {
 void load() 
}, [load])

  const visibleSupers = SUPER_CATEGORIES.filter((value) => (
    canSeeCredit || value !== bookcarsTypes.CarExpenseSuperCategory.Credit
  ))
  // Same four groups as everywhere: Paper / Credit / Recurrent /
  // Fixed · one-time. Credit absent for credit-stripped roles.
  const visibleKinds = EXPENSE_KINDS.filter((value) => canSeeCredit || value !== 'credit')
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
      car: car._id,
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

  const usualKeys = categories
    .filter((category) => category.systemKey
      && category.systemKey !== bookcarsTypes.MaintenanceExpenseType.Oil
      && superCategoryOfCategory(category) === form.superCategory)
    .map((category) => category.systemKey as bookcarsTypes.MaintenanceExpenseType)
  const pickerCategories = categories.filter((category) => (
    category.systemKey === bookcarsTypes.MaintenanceExpenseType.Oil
      ? false
      : superCategoryOfCategory(category) === form.superCategory
        || category._id === form.category
  ))

  return (
    <section className="agency-maintenance__panel" aria-label={strings.CAR_EXPENSES}>
      <div className="agency-maintenance__section-heading">
        <Typography component="h3">{strings.CAR_EXPENSES}</Typography>
        <Button
          variant="contained"
          className="agency-maintenance__recurring-action"
          startIcon={<AddRoundedIcon />}
          onClick={() => setWizardInitial({ scope: 'car', carId: car._id })}
        >
          {simpleStrings.ADD_EXPENSE}
        </Button>
      </div>
      <p className="agency-maintenance__door-help">{strings.CAR_EXPENSES_HELP}</p>
      {notice && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      {setupPrompt && !setupDismissed && (
        <div className="agency-maintenance__starter">
          <Typography component="h4">{simpleStrings.SETUP_TITLE}</Typography>
          <p className="agency-maintenance__hint">{simpleStrings.SETUP_HELP}</p>
          <Button variant="contained" onClick={() => setWizardInitial({ scope: 'car', carId: car._id, kind: 'paper' })}>
            {simpleStrings.SETUP_PAPERS}
          </Button>
          {canSeeCredit && (
            <Button variant="outlined" onClick={() => setWizardInitial({ scope: 'car', carId: car._id, kind: 'credit' })}>
              {simpleStrings.SETUP_CREDIT}
            </Button>
          )}
          <Button variant="outlined" component={Link} to="/maintenance?tab=to-pay">
            {simpleStrings.SETUP_OIL}
          </Button>
          <Button onClick={() => setSetupDismissed(true)}>{simpleStrings.SETUP_LATER}</Button>
        </div>
      )}
      {visibleKinds.map((groupKind) => {
        const rows = groupKind === 'fixed'
          ? []
          : obligations.filter((row) => kindOfObligation(row) === groupKind)
        const fixedRows = groupKind === 'fixed' ? oneOffs : []
        return (
          <div key={groupKind} className="agency-maintenance__group">
            <div className="agency-maintenance__group-heading">
              <Typography component="h4">{kindGroupLabel(groupKind)}</Typography>
              <Button
                size="small"
                className="agency-maintenance__recurring-action"
                startIcon={<AddRoundedIcon />}
                onClick={() => setWizardInitial({ scope: 'car', carId: car._id, kind: groupKind })}
              >
                {strings.ADD_CAR_EXPENSE}
              </Button>
            </div>
            {!loading && rows.length === 0 && fixedRows.length === 0 && groupKind !== 'recurrent' && (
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
                      onClick={() => void stop(obligation)}
                    >
                      {strings.DEACTIVATE}
                    </Button>
                  </span>
                </div>
              )
            })}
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
            {groupKind === 'recurrent' && (
              <div className="agency-maintenance__expense-row">
                <div>
                  <strong>{strings.OIL_MAINTENANCE}</strong>
                  <div>{strings.OIL_MAINTENANCE_HELP}</div>
                </div>
                <Button
                  component={Link}
                  to="/maintenance?tab=to-pay"
                  className="agency-maintenance__recurring-action"
                >
                  {strings.OPEN_MAINTENANCE}
                </Button>
              </div>
            )}
          </div>
        )
      })}

      <AddExpenseWizard
        open={!!wizardInitial}
        onClose={() => setWizardInitial(null)}
        cars={[car]}
        initial={wizardInitial || undefined}
        canSeeCredit={canSeeCredit}
        onSaved={() => {
          setNotice({ severity: 'success', text: simpleStrings.SAVED })
          void load()
        }}
      />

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
                  title: form.title || `${categoryDisplayLabel(category, systemLabel)} ${car.name}`,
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
            canManageTypes={canManageTypes}
            onAddType={() => setAddTypeOpen(true)}
            onManageTypes={() => setManageTypesOpen(true)}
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
        categories={categories}
        systemLabel={systemLabel}
        supplier={supplier}
        defaultSuperCategory={form.superCategory}
        onClose={() => setAddTypeOpen(false)}
        onCreated={(category) => {
          setCategories((rows) => [...rows, category])
          setAddTypeOpen(false)
          setForm({
            ...form,
            category: category._id || '',
            kind: kindForCategory(category),
            superCategory: superCategoryOfCategory(category),
            title: form.title || `${category.name} ${car.name}`,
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
      <ManageMaintenanceTypesDialog
        open={manageTypesOpen}
        categories={categories}
        systemLabel={systemLabel}
        onClose={() => setManageTypesOpen(false)}
        onChanged={() => {
          void MaintenanceCategoryService.list()
            .then((rows) => setCategories(rows || []))
            .catch(() => undefined)
        }}
      />
    </section>
  )
}

export default CarExpensesSection
