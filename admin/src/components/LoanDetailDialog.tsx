import React, { useEffect, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Skeleton,
  Typography,
} from '@mui/material'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import { formatAmount, formatDate } from '@/utils/format'
import { strings } from '@/lang/recurring-obligations'

/**
 * 29 Dec 2026 (loan/import simplicity lane) — loan detail, Car-Pro
 * shape in plain owner words, original code:
 * 1. One plain answer first: next payment amount + date + Pay.
 * 2. Left-to-pay explained in ONE line reconciling capital +
 *    interest (only when the bank table was imported; otherwise
 *    the split is honestly absent, never guessed).
 * 3. Schedule grouped paid / next / later, paid+later collapsed.
 * 4. Bank/reference/period collapsed. ONE car photo, never the
 *    4 angle slots on a money screen.
 * Paying stays the one record-payment door (onPay hands the due
 * item back to the To-pay panel).
 */

interface Props {
  loanKey: string | null
  onClose: () => void
  onPay: (item: bookcarsTypes.RecurringDueItem) => void
}

const fill = (template: string, values: Record<string, string>): string => (
  Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, value), template)
)

const LoanDetailDialog = ({ loanKey, onClose, onPay }: Props) => {
  const [detail, setDetail] = useState<bookcarsTypes.LoanDetail | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!loanKey) {
      setDetail(null)
      setError(false)
      return
    }
    let cancelled = false
    setDetail(null)
    setError(false)
    RecurringObligationService.loanDetail(loanKey)
      .then((result) => {
        if (!cancelled) setDetail(result)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
    return () => {
      cancelled = true
    }
  }, [loanKey])

  const payNext = () => {
    if (!detail?.nextPayment) return
    onPay({
      key: detail.key,
      kind: bookcarsTypes.RecurringObligationKind.Loan,
      title: detail.title,
      supplier: detail.supplier,
      car: detail.car
        ? { _id: detail.car._id, name: detail.car.name, licensePlate: detail.car.licensePlate }
        : null,
      vendor: detail.vendor,
      frequency: detail.frequency,
      dueDate: new Date(`${detail.nextPayment.dueDate}T12:00:00`),
      period: detail.nextPayment.period,
      amount: detail.nextPayment.instalment,
      paidAmount: Math.max(0, detail.nextPayment.instalment - detail.nextPayment.amount),
      remainingAmount: detail.nextPayment.amount,
      status: detail.nextPayment.overdue ? 'overdue' : 'upcoming',
      source: detail.source,
      autoDebit: detail.autoDebit,
      superCategory: bookcarsTypes.CarExpenseSuperCategory.Credit,
      scope: bookcarsTypes.ExpenseScope.Car,
      expenseKind: bookcarsTypes.ExpenseKind.Credit,
      identity: detail.identity,
      creditBalance: detail.leftToPay,
      paymentsRemaining: detail.paymentsLeft,
    })
  }

  const paidRows = detail?.rows.filter((row) => row.group === 'paid') || []
  const nextRows = detail?.rows.filter((row) => row.group === 'next') || []
  const laterRows = detail?.rows.filter((row) => row.group === 'later') || []

  const rowLine = (row: bookcarsTypes.LoanDetailRow) => (
    <div key={row.period} className="agency-maintenance__expense-row">
      <div>
        <strong>{formatDate(row.dueDate)}</strong>
        {row.principal !== undefined && row.interest !== undefined && (
          <div>
            {strings.LOAN_IMPORT_COL_CAPITAL} {formatAmount(row.principal)}
            {' · '}{strings.LOAN_IMPORT_COL_INTEREST} {formatAmount(row.interest)}
          </div>
        )}
        {row.paidAmount > 0 && row.remainingAmount > 0 && (
          <div>{strings.REMAINING.replace('{amount}', formatAmount(row.remainingAmount))}</div>
        )}
      </div>
      <strong>{formatAmount(row.amount)}</strong>
    </div>
  )

  return (
    <Dialog open={!!loanKey} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>
        {detail
          ? `${detail.car?.name || detail.title}${detail.car?.licensePlate ? ` (${detail.car.licensePlate})` : ''}`
          : strings.LOAN_DETAIL}
      </DialogTitle>
      <DialogContent className="agency-maintenance__form">
        {error && <Alert severity="error">{strings.LOAN_DETAIL_ERROR}</Alert>}
        {!detail && !error && <Skeleton height={180} aria-label={strings.LOADING} />}
        {detail && (
          <>
            {detail.car?.image && (
              <img
                src={bookcarsHelper.joinURL(env.CDN_CARS, detail.car.image) || undefined}
                alt={detail.car.name}
                style={{ width: '100%', maxHeight: 180, objectFit: 'cover', borderRadius: 8 }}
              />
            )}
            {/* 1 — the one plain answer first. */}
            {detail.nextPayment ? (
              <>
                <Typography component="p" sx={{ fontSize: 20, fontWeight: 700 }}>
                  {fill(
                    detail.nextPayment.overdue ? strings.LOAN_NEXT_OVERDUE : strings.LOAN_NEXT_PAYMENT,
                    {
                      amount: formatAmount(detail.nextPayment.amount),
                      date: formatDate(detail.nextPayment.dueDate),
                    },
                  )}
                </Typography>
                <Button variant="contained" fullWidth onClick={payNext}>
                  {strings.RECORD_PAYMENT} {formatAmount(detail.nextPayment.amount)}
                </Button>
              </>
            ) : (
              <Typography component="p" sx={{ fontSize: 18, fontWeight: 700 }}>
                {strings.LOAN_ALL_PAID}
              </Typography>
            )}
            {/* 2 — left-to-pay, reconciled in one line. */}
            {detail.leftToPay !== null && detail.paymentsTotal !== null ? (
              <>
                <Typography component="p" sx={{ mt: 2, fontWeight: 600 }}>
                  {detail.split
                    ? fill(strings.LOAN_LEFT_LINE, {
                      left: formatAmount(detail.leftToPay),
                      capital: formatAmount(detail.split.capitalLeft),
                      interest: formatAmount(detail.split.interestLeft),
                      done: String(detail.paymentsDone),
                      total: String(detail.paymentsTotal),
                    })
                    : fill(strings.LOAN_LEFT_LINE_NOSPLIT, {
                      left: formatAmount(detail.leftToPay),
                      done: String(detail.paymentsDone),
                      total: String(detail.paymentsTotal),
                      monthly: formatAmount(detail.monthlyAmount),
                    })}
                </Typography>
                {detail.percentPaid !== null && (
                  <Typography component="p" variant="body2">
                    {fill(strings.LOAN_PAID_OF, {
                      done: String(detail.paymentsDone),
                      total: String(detail.paymentsTotal),
                      percent: String(detail.percentPaid),
                    })}
                  </Typography>
                )}
                {detail.split && !detail.split.splitReconciles && (
                  <Alert severity="warning" sx={{ mt: 1 }}>{strings.LOAN_SPLIT_MISMATCH}</Alert>
                )}
                {detail.split ? (
                  <p className="agency-maintenance__hint">
                    {strings.LOAN_CAPITAL_LEFT_NOTE.replace('{amount}', formatAmount(detail.split.capitalLeft))}
                  </p>
                ) : (
                  <p className="agency-maintenance__hint">{strings.LOAN_NO_SPLIT_NOTE}</p>
                )}
              </>
            ) : (
              <Alert severity="info" sx={{ mt: 2 }}>{strings.LOAN_END_NOT_SET}</Alert>
            )}
            {/* 3 — schedule grouped paid / next / later. */}
            <Typography component="h3" sx={{ mt: 2 }}>{strings.LOAN_SCHEDULE}</Typography>
            {paidRows.length > 0 && (
              <Accordion disableGutters elevation={0}>
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Typography>{strings.LOAN_GROUP_PAID.replace('{count}', String(paidRows.length))}</Typography>
                </AccordionSummary>
                <AccordionDetails>{paidRows.map(rowLine)}</AccordionDetails>
              </Accordion>
            )}
            {nextRows.length > 0 && (
              <>
                <Typography component="h4" sx={{ mt: 1 }}>{strings.LOAN_GROUP_NEXT}</Typography>
                {nextRows.map(rowLine)}
              </>
            )}
            {laterRows.length > 0 && (
              <Accordion disableGutters elevation={0}>
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Typography>{strings.LOAN_GROUP_LATER.replace('{count}', String(laterRows.length))}</Typography>
                </AccordionSummary>
                <AccordionDetails>{laterRows.map(rowLine)}</AccordionDetails>
              </Accordion>
            )}
            {/* 4 — reference details, collapsed. */}
            <Accordion disableGutters elevation={0}>
              <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                <Typography>{strings.LOAN_DETAILS_COLLAPSED}</Typography>
              </AccordionSummary>
              <AccordionDetails>
                {detail.vendor && <div>{strings.LOAN_BANK}: {detail.vendor}</div>}
                {detail.identity && (
                  <div>{strings.LOAN_REFERENCE}: <bdi dir="ltr">{detail.identity}</bdi></div>
                )}
                <div>
                  {fill(strings.LOAN_PERIOD, {
                    from: formatDate(detail.firstDueDate),
                    to: detail.lastDueDate ? formatDate(detail.lastDueDate) : '—',
                  })}
                </div>
                <div>{strings.LOAN_MONTHLY.replace('{amount}', formatAmount(detail.monthlyAmount))}</div>
                {detail.autoDebit && <div>{strings.AUTO_DEBIT}</div>}
              </AccordionDetails>
            </Accordion>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{strings.CLOSE}</Button>
      </DialogActions>
    </Dialog>
  )
}

export default LoanDetailDialog
