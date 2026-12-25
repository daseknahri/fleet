import React, { useCallback, useEffect, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/recurring-obligations'

/**
 * 25 Dec 2026 (Track B) — monthly car payment + assurance + other
 * recurring costs, inside the Maintenance & expenses tab:
 * due/upcoming list (loan derived from car financing, stored
 * obligations, insurance-expiry hints), one-tap Record payment
 * (server creates expense + payment through the existing flow, so
 * cash/bank journals and reports count it exactly once), and the
 * monthly cash-flow summary. Deposit مبلغ الضمان never counts.
 */

interface Props {
  cars: bookcarsTypes.Car[]
  canManage: boolean
  // 25 Dec 2026 (simplify) - compact = due list + Record payment
  // only (Cash Journal: car papers / monthly payments where the
  // money is counted). Full panel keeps obligations + cash flow.
  compact?: boolean
  onPaid?: () => void
  defaultMethod?: bookcarsTypes.RentalPaymentMethod
}

const currentMonth = (): string => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

const kindLabel = (kind: bookcarsTypes.RecurringObligationKind): string => {
  switch (kind) {
    case bookcarsTypes.RecurringObligationKind.Loan: return strings.KIND_LOAN
    case bookcarsTypes.RecurringObligationKind.Insurance: return strings.KIND_INSURANCE
    case bookcarsTypes.RecurringObligationKind.Vignette: return strings.KIND_VIGNETTE
    case bookcarsTypes.RecurringObligationKind.Visite: return strings.KIND_VISITE
    case bookcarsTypes.RecurringObligationKind.Tax: return strings.KIND_TAX
    default: return strings.KIND_OTHER
  }
}

const frequencyLabel = (frequency: bookcarsTypes.RecurringFrequency): string => {
  switch (frequency) {
    case bookcarsTypes.RecurringFrequency.Quarterly: return strings.FREQ_QUARTERLY
    case bookcarsTypes.RecurringFrequency.Semiannual: return strings.FREQ_SEMIANNUAL
    case bookcarsTypes.RecurringFrequency.Annual: return strings.FREQ_ANNUAL
    default: return strings.FREQ_MONTHLY
  }
}

const statusLabel = (status: bookcarsTypes.RecurringDueItem['status']): string => {
  switch (status) {
    case 'overdue': return strings.STATUS_OVERDUE
    case 'due': return strings.STATUS_DUE
    case 'partial': return strings.STATUS_PARTIAL
    case 'paid': return strings.STATUS_PAID
    default: return strings.STATUS_UPCOMING
  }
}

interface ObligationForm {
  id?: string
  kind: bookcarsTypes.RecurringObligationKind
  car: string
  title: string
  amount: string
  frequency: bookcarsTypes.RecurringFrequency
  firstDueDate: string
  vendor: string
}

const emptyForm = (): ObligationForm => ({
  kind: bookcarsTypes.RecurringObligationKind.Insurance,
  car: '',
  title: '',
  amount: '',
  frequency: bookcarsTypes.RecurringFrequency.Monthly,
  firstDueDate: new Date().toISOString().slice(0, 10),
  vendor: '',
})

const RecurringObligations = ({ cars, canManage, compact, onPaid, defaultMethod }: Props) => {
  const [month, setMonth] = useState(currentMonth())
  const [items, setItems] = useState<bookcarsTypes.RecurringDueItem[]>([])
  const [obligations, setObligations] = useState<bookcarsTypes.RecurringObligation[]>([])
  const [cashflow, setCashflow] = useState<bookcarsTypes.CashFlowSummary | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [notice, setNotice] = useState<{ severity: 'success' | 'warning' | 'error', text: string } | null>(null)
  const [payTarget, setPayTarget] = useState<bookcarsTypes.RecurringDueItem | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10))
  const [payMethod, setPayMethod] = useState<bookcarsTypes.RentalPaymentMethod>(bookcarsTypes.RentalPaymentMethod.BankTransfer)
  const [payReference, setPayReference] = useState('')
  const [saving, setSaving] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<ObligationForm>(emptyForm())

  const load = useCallback(async () => {
    try {
      const [dueResult, obligationRows, cashflowResult] = await Promise.all([
        RecurringObligationService.due(month),
        compact ? Promise.resolve([]) : RecurringObligationService.list(),
        compact ? Promise.resolve(null) : RecurringObligationService.cashflow(month),
      ])
      setItems(dueResult.items || [])
      setObligations((obligationRows || []).filter((o) => o.active))
      setCashflow(cashflowResult)
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }, [month, compact])

  useEffect(() => {
    void load()
  }, [load])

  const openPay = (item: bookcarsTypes.RecurringDueItem) => {
    setPayTarget(item)
    setPayAmount(String(item.remainingAmount || item.amount || ''))
    setPayDate(new Date().toISOString().slice(0, 10))
    setPayMethod(defaultMethod || bookcarsTypes.RentalPaymentMethod.BankTransfer)
    setPayReference('')
  }

  const confirmPay = async () => {
    if (!payTarget) {
      return
    }
    const amount = Number(payAmount)
    // E2E-A: strict money, a real date, and never above the
    // remaining amount for the period.
    const remaining = payTarget.remainingAmount ?? payTarget.amount
    if (!isMoneyValue(payAmount) || !payDate || (remaining !== undefined && remaining !== null && amount > remaining + 0.005)) {
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
      return
    }
    setSaving(true)
    try {
      await RecurringObligationService.recordPayment({
        key: payTarget.key,
        period: payTarget.period,
        dueDate: payTarget.dueDate,
        amount,
        method: payMethod,
        date: new Date(`${payDate}T12:00:00`),
        reference: payReference.trim() || undefined,
      })
      setPayTarget(null)
      setNotice({ severity: 'success', text: strings.PAID_OK })
      await load()
      onPaid?.()
    } catch (error) {
      const status = (error as { response?: { status?: number, data?: unknown } })?.response?.status
      const detail = (error as { response?: { data?: unknown } })?.response?.data
      if (status === 409 && typeof detail === 'string' && detail.includes('RECURRING_PERIOD_ALREADY_PAID')) {
        // Already paid elsewhere: close and reload, nothing doubled.
        setPayTarget(null)
        setNotice({ severity: 'warning', text: strings.DUPLICATE })
        await load()
      } else {
        // Keep the dialog open with the typed amount/date (fullproc
        // C): e.g. cash with no open session - open the session or
        // switch method and confirm again, do not re-type.
        setNotice({ severity: 'error', text: typeof detail === 'string' && detail ? detail : strings.SAVE_ERROR })
      }
    } finally {
      setSaving(false)
    }
  }

  const openNew = (prefill?: Partial<ObligationForm>) => {
    setForm({ ...emptyForm(), ...prefill })
    setFormOpen(true)
  }

  const openEdit = (obligation: bookcarsTypes.RecurringObligation) => {
    setForm({
      id: obligation._id,
      kind: obligation.kind,
      car: typeof obligation.car === 'string' ? obligation.car : obligation.car?._id || '',
      title: obligation.title,
      amount: String(obligation.amount),
      frequency: obligation.frequency,
      firstDueDate: new Date(obligation.firstDueDate).toISOString().slice(0, 10),
      vendor: obligation.vendor || '',
    })
    setFormOpen(true)
  }

  const saveForm = async () => {
    const amount = Number(form.amount)
    if (!form.title.trim() || !isMoneyValue(form.amount) || !form.firstDueDate) {
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
      return
    }
    const payload: bookcarsTypes.UpsertRecurringObligationPayload = {
      kind: form.kind,
      car: form.car || null,
      title: form.title.trim(),
      amount,
      frequency: form.frequency,
      firstDueDate: new Date(`${form.firstDueDate}T12:00:00`),
      vendor: form.vendor.trim() || undefined,
      active: true,
    }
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
      const detail = (error as { response?: { data?: unknown } })?.response?.data
      setNotice({
        severity: 'error',
        text: typeof detail === 'string' && detail.includes('RECURRING_DUPLICATE_KIND')
          ? strings.DUPLICATE_KIND
          : typeof detail === 'string' && detail ? detail : strings.SAVE_ERROR,
      })
    } finally {
      setSaving(false)
    }
  }

  const deactivate = async (obligation: bookcarsTypes.RecurringObligation) => {
    if (!obligation._id || !window.confirm(strings.DEACTIVATE_CONFIRM)) {
      return
    }
    try {
      await RecurringObligationService.deactivate(obligation._id)
      await load()
    } catch {
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
    }
  }

  const cfRows: Array<[string, number]> = cashflow ? [
    [strings.CF_INCOME, cashflow.income],
    [strings.CF_LOAN, -cashflow.outs.loan],
    [strings.CF_INSURANCE, -cashflow.outs.insurance],
    [strings.CF_MAINTENANCE, -cashflow.outs.maintenance],
    [strings.CF_OTHER, -cashflow.outs.other],
    [strings.CF_TOTAL_OUT, -cashflow.outs.total],
    [strings.CF_NET, cashflow.net],
    [strings.CF_DUE_UNPAID, cashflow.dueUnpaidTotal],
  ] : []

  return (
    <section className="agency-maintenance__panel" aria-label={strings.TITLE}>
      <div className="agency-maintenance__section-heading">
        <Typography component="h2">{strings.TITLE}</Typography>
      </div>
      {!compact && <p>{strings.SUBTITLE}</p>}
      {loadError && <Alert severity="error">{strings.LOAD_ERROR}</Alert>}
      {notice && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      {!compact && <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', margin: '12px 0' }}>
        <TextField
          size="small"
          type="month"
          label={strings.MONTH}
          slotProps={{ inputLabel: { shrink: true } }}
          value={month}
          onChange={(event) => setMonth(event.target.value || currentMonth())}
        />
        {canManage && (
          <Button variant="outlined" startIcon={<AddRoundedIcon />} onClick={() => openNew()}>
            {strings.ADD}
          </Button>
        )}
      </div>}

      <Typography component="h3">{strings.DUE_TITLE}</Typography>
      {(compact ? items.filter((item) => item.status === 'overdue' || item.status === 'due' || item.status === 'partial' || item.needsAmount) : items).length === 0 && <p>{strings.EMPTY}</p>}
      {(compact ? items.filter((item) => item.status === 'overdue' || item.status === 'due' || item.status === 'partial' || item.needsAmount) : items).map((item) => (
        <Card key={`${item.key}|${item.period}`} style={{ marginBottom: 8 }}>
          <CardContent style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <strong>{kindLabel(item.kind)} — {item.title}</strong>
              {item.car?.licensePlate ? ` (${item.car.licensePlate})` : ''}
              <div>
                {strings.DUE_ON.replace('{date}', formatDate(item.dueDate))}
                {' · '}{strings.PERIOD.replace('{period}', item.period)}
                {' · '}{frequencyLabel(item.frequency)}
                {item.vendor ? ` · ${item.vendor}` : ''}
              </div>
              <div>
                <strong>{statusLabel(item.status)}</strong>
                {item.needsAmount
                  ? ` · ${strings.NEEDS_AMOUNT}`
                  : ` · ${formatAmount(item.amount)}${item.remainingAmount > 0 && item.remainingAmount !== item.amount ? ` · ${strings.REMAINING.replace('{amount}', formatAmount(item.remainingAmount))}` : ''}`}
                {item.source === 'financing' ? ` · ${strings.FROM_FINANCING}` : ''}
                {item.autoDebit ? ` · ${strings.AUTO_DEBIT}` : ''}
              </div>
            </div>
            {canManage && item.needsAmount && (
              <Button
                variant="outlined"
                onClick={() => openNew({
                  kind: item.kind,
                  car: item.car?._id || '',
                  title: `${kindLabel(item.kind)} ${item.title}`,
                  frequency: bookcarsTypes.RecurringFrequency.Annual,
                  firstDueDate: new Date(item.dueDate).toISOString().slice(0, 10),
                  vendor: item.vendor || '',
                })}
              >
                {strings.ADD_PREMIUM}
              </Button>
            )}
            {canManage && !item.needsAmount && item.status !== 'paid' && (
              <Button variant="contained" onClick={() => openPay(item)}>
                {strings.RECORD_PAYMENT}
              </Button>
            )}
          </CardContent>
        </Card>
      ))}

      {!compact && obligations.length > 0 && (
        <>
          <Typography component="h3">{strings.OBLIGATIONS}</Typography>
          {obligations.map((obligation) => (
            <Card key={obligation._id} style={{ marginBottom: 8 }}>
              <CardContent style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <strong>{obligation.title}</strong>
                  <div>
                    {kindLabel(obligation.kind)}
                    {' · '}{formatAmount(obligation.amount)}
                    {' · '}{frequencyLabel(obligation.frequency)}
                    {obligation.vendor ? ` · ${obligation.vendor}` : ''}
                  </div>
                </div>
                {canManage && (
                  <span>
                    <Button size="small" onClick={() => openEdit(obligation)}>{strings.EDIT}</Button>
                    <Button size="small" color="error" onClick={() => void deactivate(obligation)}>{strings.DEACTIVATE}</Button>
                  </span>
                )}
              </CardContent>
            </Card>
          ))}
        </>
      )}

      {!compact && cashflow && (
        <>
          <Typography component="h3">{strings.CF_TITLE}</Typography>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
            {cfRows.map(([label, value]) => (
              <Card key={label}><CardContent><small>{label}</small><div><strong>{formatAmount(value, cashflow.currency)}</strong></div></CardContent></Card>
            ))}
          </div>
          <p>{strings.CF_DEPOSIT_NOTE.replace('{amount}', formatAmount(cashflow.depositsExcluded, cashflow.currency))}</p>
          {cashflow.untrackedOuts > 0 && (
            <p>{strings.CF_UNTRACKED_NOTE.replace('{amount}', formatAmount(cashflow.untrackedOuts, cashflow.currency))}</p>
          )}
        </>
      )}

      {!compact && <Accordion disableGutters elevation={0}>
        <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
          <Typography component="h3">{strings.GUIDE_TITLE}</Typography>
        </AccordionSummary>
        <AccordionDetails>
          {strings.GUIDE_BODY.split('\n').map((line: string, index: number) => <p key={index}>{line}</p>)}
        </AccordionDetails>
      </Accordion>}

      <Dialog open={!!payTarget} onClose={() => setPayTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{payTarget ? strings.PAY_TITLE.replace('{title}', payTarget.title) : ''}</DialogTitle>
        <DialogContent style={{ display: 'grid', gap: 12, paddingTop: 12 }}>
          {notice && notice.severity === 'error' && <Alert severity="error" onClose={() => setNotice(null)}>{notice.text}</Alert>}
          {payTarget && payTarget.remainingAmount > 0 && (
            <p style={{ margin: 0 }}>{strings.REMAINING.replace('{amount}', formatAmount(payTarget.remainingAmount))} · {kindLabel(payTarget.kind)}{payTarget.car?.licensePlate ? ` · ${payTarget.car.licensePlate}` : ''}</p>
          )}
          <TextField label={strings.AMOUNT} type="number" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} slotProps={{ htmlInput: { min: 0, step: '0.01' } }} />
          <TextField label={strings.DATE} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField select label={strings.METHOD} value={payMethod} onChange={(e) => setPayMethod(e.target.value as bookcarsTypes.RentalPaymentMethod)}>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Cash}>{strings.METHOD_CASH}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.BankTransfer}>{strings.METHOD_BANK}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Card}>{strings.METHOD_CARD}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Other}>{strings.METHOD_OTHER}</MenuItem>
          </TextField>
          <TextField label={strings.REFERENCE} value={payReference} onChange={(e) => setPayReference(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPayTarget(null)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={saving || !(Number(payAmount) > 0)} onClick={() => void confirmPay()}>{strings.CONFIRM_PAY}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={formOpen} onClose={() => setFormOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{form.id ? strings.FORM_TITLE_EDIT : strings.FORM_TITLE_NEW}</DialogTitle>
        <DialogContent style={{ display: 'grid', gap: 12, paddingTop: 12 }}>
          {notice && notice.severity === 'error' && <Alert severity="error" onClose={() => setNotice(null)}>{notice.text}</Alert>}
          <TextField label={strings.FIELD_TITLE} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <TextField select label={strings.FIELD_KIND} value={form.kind} onChange={(e) => {
            const kind = e.target.value as bookcarsTypes.RecurringObligationKind
            const car = cars.find((row) => row._id === form.car)
            setForm({
              ...form,
              kind,
              // Name follows kind + car until typed by hand.
              title: form.title.trim() ? form.title : `${kindLabel(kind)}${car ? ` ${car.name}` : ''}`,
            })
          }}>
            {Object.values(bookcarsTypes.RecurringObligationKind)
              // The monthly car payment comes from car financing -
              // offering Loan here too invited a second door. Existing
              // manual loan obligations can still be edited.
              .filter((kind) => form.id || kind !== bookcarsTypes.RecurringObligationKind.Loan)
              .map((kind) => (
                <MenuItem key={kind} value={kind}>{kindLabel(kind)}</MenuItem>
              ))}
          </TextField>
          <TextField select label={strings.FIELD_CAR} value={form.car} onChange={(e) => {
            const carId = e.target.value
            const car = cars.find((row) => row._id === carId)
            setForm({
              ...form,
              car: carId,
              title: form.title.trim() ? form.title : `${kindLabel(form.kind)}${car ? ` ${car.name}` : ''}`,
            })
          }}>
            <MenuItem value="">{strings.NO_CAR}</MenuItem>
            {cars.map((car) => (
              <MenuItem key={car._id} value={car._id}>{car.name}{car.licensePlate ? ` (${car.licensePlate})` : ''}</MenuItem>
            ))}
          </TextField>
          <TextField label={strings.FIELD_AMOUNT} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} slotProps={{ htmlInput: { min: 0, step: '0.01' } }} />
          <TextField select label={strings.FIELD_FREQUENCY} value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as bookcarsTypes.RecurringFrequency })}>
            {Object.values(bookcarsTypes.RecurringFrequency).map((frequency) => (
              <MenuItem key={frequency} value={frequency}>{frequencyLabel(frequency)}</MenuItem>
            ))}
          </TextField>
          <TextField label={strings.FIELD_FIRST_DUE} type="date" value={form.firstDueDate} onChange={(e) => setForm({ ...form, firstDueDate: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField label={strings.FIELD_VENDOR} value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setFormOpen(false)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={saving} onClick={() => void saveForm()}>{strings.SAVE}</Button>
        </DialogActions>
      </Dialog>
    </section>
  )
}

export default RecurringObligations
