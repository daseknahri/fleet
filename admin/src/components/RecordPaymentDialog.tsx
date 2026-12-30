import React, { useEffect, useRef, useState } from 'react'
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as UserService from '@/services/UserService'
import { strings } from '@/lang/payments'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { formatAmount as formatSharedAmount, MAX_MONEY_AMOUNT } from '@/utils/format'
import * as helper from '@/utils/helper'

interface Props {
  open: boolean
  bookingId: string
  bookingReference: string
  /** Prefill: the rent still remaining, when known. */
  initialAmount?: number
  onClose: () => void
  onRecorded: (message: string) => void
}

const formatAmount = (amount: number) => formatSharedAmount(amount)

// R15 — record a payment against ONE booking (booking detail state
// strip). Same mechanics as the Payments dialog: stable idempotency
// key per dialog open, purpose-remaining cap from the server, saving
// state, error inside the dialog. NOTE (WhatsApp overlap): this is
// the staff desk-recording path only; the customer WhatsApp payment
// flow lives on its own branch and is not built here.
const RecordPaymentDialog = ({ open, bookingId, bookingReference, initialAmount, onClose, onRecorded }: Props) => {
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<bookcarsTypes.RentalPaymentMethod>(bookcarsTypes.RentalPaymentMethod.Cash)
  const [purpose, setPurpose] = useState<bookcarsTypes.RentalPaymentPurpose>(bookcarsTypes.RentalPaymentPurpose.Rent)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [remaining, setRemaining] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const createKey = useRef('')
  const savingRef = useRef(false)

  useEffect(() => {
    if (!open) {
      return
    }
    createKey.current = globalThis.crypto.randomUUID()
    setAmount(initialAmount && initialAmount > 0 ? String(initialAmount) : '')
    setMethod(bookcarsTypes.RentalPaymentMethod.Cash)
    setPurpose(bookcarsTypes.RentalPaymentPurpose.Rent)
    setDate(new Date().toISOString().slice(0, 10))
    setReference('')
    setNote('')
    setError('')
    setSaving(false)
  }, [open, initialAmount])

  useEffect(() => {
    if (!open || !bookingId) {
      return undefined
    }
    let cancelled = false
    RentalPaymentService.purposeRemaining(bookingId, purpose)
      .then((res) => {
        if (!cancelled) {
          setRemaining(res.remaining)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRemaining(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, bookingId, purpose])

  const save = async () => {
    const value = Number(amount)
    if (!date || !Number.isFinite(value) || value <= 0 || value > MAX_MONEY_AMOUNT || (remaining !== null && value > remaining + 0.005)) {
      setError(feedbackStrings.AMOUNT_INVALID.replace('{remaining}', remaining !== null ? formatAmount(remaining) : '—'))
      return
    }
    if (savingRef.current) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const payment = await RentalPaymentService.create({
        booking: bookingId,
        date: new Date(`${date}T12:00:00`),
        amount: value,
        method,
        purpose,
        direction: bookcarsTypes.RentalPaymentDirection.Credit,
        idempotencyKey: createKey.current || (createKey.current = globalThis.crypto.randomUUID()),
        reference: reference.trim(),
        note: note.trim(),
      })
      onClose()
      onRecorded(payment.statusRefresh?.conflict
        ? strings.REFRESH_CONFLICT.replace('{reason}', helper.localizeConflictReason(payment.statusRefresh.conflictReason))
        : feedbackStrings.PAYMENT_RECORDED.replace('{amount}', formatAmount(value)).replace('{reference}', bookingReference))
    } catch (err) {
      const conflict = (err as { response?: { data?: { statusRefresh?: { conflict?: boolean, conflictReason?: string } } } })?.response?.data?.statusRefresh
      if (conflict?.conflict) {
        onClose()
        onRecorded(strings.REFRESH_CONFLICT.replace('{reason}', helper.localizeConflictReason(conflict.conflictReason)))
        return
      }
      const code = (err as { code?: string })?.code
      // E2E-A: sanitized shared error text (no raw HTML/code).
      setError(code === 'ECONNABORTED' || code === 'ETIMEDOUT'
        ? feedbackStrings.TIMEOUT_CHECK
        : helper.getErrorMessage(err, strings.SAVE_ERROR))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>{feedbackStrings.RECORD_PAYMENT}<HelpIcon text={`${helpStrings.HELP_RECORD_PAYMENT} ${helpStrings.HELP_PARTIAL_OVERPAY} ${helpStrings.HELP_DEPOSIT_METHOD}`} /></DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: 1 }}>
        <Typography>{`${feedbackStrings.BOOKING}: ${bookingReference}`}</Typography>
        {remaining !== null && (
          <Typography variant="body2">{feedbackStrings.REMAINING.replace('{amount}', formatAmount(remaining))}</Typography>
        )}
        <TextField autoFocus type="number" label={strings.AMOUNT} value={amount} onChange={(e) => setAmount(e.target.value)} inputProps={{ min: 0, step: 0.01, max: MAX_MONEY_AMOUNT }} />
        <TextField select label={strings.METHOD} value={method} onChange={(e) => setMethod(e.target.value as bookcarsTypes.RentalPaymentMethod)} SelectProps={{ native: true }}>
          <option value={bookcarsTypes.RentalPaymentMethod.Cash}>{strings.CASH}</option>
          <option value={bookcarsTypes.RentalPaymentMethod.BankTransfer}>{strings.BANK}</option>
          {purpose !== bookcarsTypes.RentalPaymentPurpose.Deposit && <option value={bookcarsTypes.RentalPaymentMethod.Card}>{strings.CARD}</option>}
          {purpose !== bookcarsTypes.RentalPaymentPurpose.Deposit && <option value={bookcarsTypes.RentalPaymentMethod.Cheque}>{strings.CHEQUE}</option>}
          {purpose !== bookcarsTypes.RentalPaymentPurpose.Deposit && <option value={bookcarsTypes.RentalPaymentMethod.Other}>{strings.OTHER}</option>}
        </TextField>
        <TextField select label={strings.PURPOSE_FIELD} value={purpose} onChange={(e) => { const p = e.target.value as bookcarsTypes.RentalPaymentPurpose; setPurpose(p); if (p === bookcarsTypes.RentalPaymentPurpose.Deposit && method !== bookcarsTypes.RentalPaymentMethod.Cash && method !== bookcarsTypes.RentalPaymentMethod.BankTransfer) setMethod(bookcarsTypes.RentalPaymentMethod.Cash) }} SelectProps={{ native: true }}>
          <option value={bookcarsTypes.RentalPaymentPurpose.Rent}>{strings.RENT}</option>
          <option value={bookcarsTypes.RentalPaymentPurpose.Deposit}>{strings.DEPOSIT}</option>
          <option value={bookcarsTypes.RentalPaymentPurpose.ChargeCash}>{strings.CHARGE_CASH}</option>
        </TextField>
        <TextField type="date" label={strings.DATE_FIELD} value={date} onChange={(e) => setDate(e.target.value)} InputLabelProps={{ shrink: true }} />
        <TextField label={strings.REFERENCE} value={reference} onChange={(e) => setReference(e.target.value)} />
        <TextField label={strings.NOTE} value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>{strings.CANCEL}</Button>
        <Button variant="contained" onClick={save} disabled={saving}>{saving ? feedbackStrings.WORKING : strings.SAVE}</Button>
      </DialogActions>
    </Dialog>
  )
}

export default RecordPaymentDialog
