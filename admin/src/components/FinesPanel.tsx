import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, InputLabel, MenuItem, Select, TextField, Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as FineService from '@/services/FineService'
import { formatAmount, formatDate } from '@/utils/format'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/invoices'
import * as helper from '@/utils/helper'

/**
 * Car-Pro R2 (P2.1) — fines tab on the Invoices page.
 * Record the paper (car + date/time + amount + document reference),
 * find the contract that had the car, attach, recharge the client
 * (pending contract charge, approval decides), then mark paid/closed.
 * Read-only roles see the list; recording/recharge needs ManageInvoices
 * (canManage), enforced again by the API.
 */
interface FinesPanelProps {
  // R5 roles: canRecord = record avis + attach (counter included);
  // canManage = designate/recharge/paid/dismiss + admin fee.
  canRecord?: boolean
  cars: bookcarsTypes.Car[]
  canManage: boolean
}

const statusLabel = (status: bookcarsTypes.FineStatus): string => (
  status === bookcarsTypes.FineStatus.Designated ? strings.F_DESIGNATED
    : status === bookcarsTypes.FineStatus.Matched ? strings.F_MATCHED
    : status === bookcarsTypes.FineStatus.Recharged ? strings.F_RECHARGED
      : status === bookcarsTypes.FineStatus.Paid ? strings.F_PAID
        : status === bookcarsTypes.FineStatus.Dismissed ? strings.F_DISMISSED
          : strings.F_RECORDED
)

const statusColor = (status: bookcarsTypes.FineStatus) => (
  status === bookcarsTypes.FineStatus.Designated ? 'success'
    : status === bookcarsTypes.FineStatus.Paid ? 'success'
    : status === bookcarsTypes.FineStatus.Recharged ? 'primary'
      : status === bookcarsTypes.FineStatus.Matched ? 'warning'
        : status === bookcarsTypes.FineStatus.Dismissed ? 'default' : 'error'
) as 'success' | 'primary' | 'warning' | 'error' | 'default'

const carLabelOf = (fine: bookcarsTypes.Fine): string => {
  const car = fine.car && typeof fine.car !== 'string' ? fine.car : undefined
  return car ? `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}` : (fine.plateSnapshot || '—')
}

const clientLabelOf = (fine: bookcarsTypes.Fine): string => (
  fine.clientSnapshot?.companyName || fine.clientSnapshot?.name || '—'
)

const contractLabelOf = (fine: bookcarsTypes.Fine): string => {
  const booking = fine.booking && typeof fine.booking !== 'string' ? fine.booking : undefined
  return booking?.reference || (typeof fine.booking === 'string' ? fine.booking.slice(-8).toUpperCase() : '—')
}

const FinesPanel = ({ cars, canManage, canRecord }: FinesPanelProps) => {
  const [fines, setFines] = useState<bookcarsTypes.Fine[]>([])
  // R28 #6: one bounded server page + truthful total.
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const pageRef = useRef(1)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [carId, setCarId] = useState('')
  const [occurredAt, setOccurredAt] = useState('')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [documentRef, setDocumentRef] = useState('')
  const [deadline, setDeadline] = useState('')
  const [note, setNote] = useState('')
  const [suggestTarget, setSuggestTarget] = useState<bookcarsTypes.Fine | null>(null)
  const [suggestions, setSuggestions] = useState<bookcarsTypes.FineBookingSuggestion[]>([])
  const [notificationDate, setNotificationDate] = useState('')
  const [place, setPlace] = useState('')
  const [adminFee, setAdminFee] = useState('')
  const [designateTarget, setDesignateTarget] = useState<bookcarsTypes.Fine | null>(null)
  const [designationProof, setDesignationProof] = useState('')
  const [dismissTarget, setDismissTarget] = useState<bookcarsTypes.Fine | null>(null)
  const [dismissReason, setDismissReason] = useState('')

  const load = useCallback(async (targetPage: number = pageRef.current): Promise<void> => {
    setLoading(true)
    try {
      const result = await FineService.list({ page: targetPage, size: 50 })
      // Last row of a later page closed/moved: step back to the
      // last real page instead of showing a false empty list.
      if (result.rows.length === 0 && result.total > 0 && targetPage > 1) {
        await load(Math.ceil(result.total / 50))
        return
      }
      pageRef.current = result.page
      setPage(result.page)
      setTotal(result.total)
      setFines(result.rows)
      setError('')
    } catch (err) {
      setError(strings.ERROR)
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
 void load() 
}, [load])

  const run = async (action: () => Promise<unknown>, success: string) => {
    if (busyRef.current) {
return
}
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      setNotice(success)
      await load()
    } catch (err) {
      setError(strings.ACTION_ERROR)
      helper.error(err)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const handleCreate = () => {
    const value = Number(amount)
    if (!carId || !occurredAt || !Number.isFinite(value) || value <= 0) {
      setError(commonStrings.FIELD_NOT_VALID)
      return
    }
    void run(async () => {
      await FineService.create({
        car: carId,
        occurredAt: new Date(occurredAt).toISOString(),
        amount: value,
        reference: reference.trim() || undefined,
        documentRef: documentRef.trim() || undefined,
        paymentDeadline: deadline ? new Date(deadline).toISOString() : undefined,
        notificationDate: notificationDate ? new Date(notificationDate).toISOString() : undefined,
        place: place.trim() || undefined,
        adminFee: adminFee ? Number(adminFee) : undefined,
        note: note.trim() || undefined,
        idempotencyKey: `fine-ui:${carId}:${occurredAt}:${value}:${reference.trim()}`,
      })
      setCreateOpen(false)
      setCarId(''); setOccurredAt(''); setAmount(''); setReference(''); setDocumentRef(''); setDeadline(''); setNote(''); setNotificationDate(''); setPlace(''); setAdminFee('')
    }, strings.F_CREATED_OK)
  }

  const openSuggestions = (fine: bookcarsTypes.Fine) => {
    setSuggestTarget(fine)
    setSuggestions([])
    FineService.suggestions(fine._id as string)
      .then(setSuggestions)
      .catch((err) => {
 setError(strings.ACTION_ERROR); helper.error(err) 
})
  }

  return (
    <Box>
      <Typography className="agency-invoices__subtitle" sx={{ mb: 2 }}>{strings.F_SUBTITLE}</Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
      {canRecord && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 2 }}>
          <Button variant="contained" startIcon={<AddRoundedIcon />} disabled={busy} onClick={() => setCreateOpen(true)}>
            {strings.F_CREATE}
          </Button>
        </Box>
      )}
      {loading ? (
        <Box sx={{ p: 5, textAlign: 'center' }}><CircularProgress /><Typography>{strings.F_LOADING}</Typography></Box>
      ) : fines.length === 0 ? (
        <Typography sx={{ p: 3 }}>{strings.F_EMPTY}</Typography>
      ) : (
        <div className="agency-invoices__panel">
          <div className="agency-invoices__head agency-invoices__grid agency-invoices__grid--quotes">
            <span>{strings.F_OCCURRED}</span><span>{strings.F_CAR}</span><span>{strings.F_CLIENT}</span>
            <span>{strings.F_STATUS}</span><span>{strings.F_AMOUNT}</span><span />
          </div>
          {fines.map((fine) => (
            <div key={fine._id} className="agency-invoices__row agency-invoices__grid agency-invoices__grid--quotes">
              <span data-label={strings.F_OCCURRED}>
                <strong>{formatDate(fine.occurredAt)}</strong>
                {fine.reference && <><br /><small>{fine.reference}</small></>}
                {fine.overdue && <><br /><Chip size="small" color="error" label={strings.F_OVERDUE} /></>}
                {!fine.overdue && fine.alertLevel && fine.alertLevel !== 'none' && typeof fine.daysToDeadline === 'number' && (
                  <><br /><Chip size="small" color={fine.alertLevel === 'd10' ? 'warning' : 'error'} label={strings.F_ALERT_DAYS.replace('{days}', String(fine.daysToDeadline))} /></>
                )}
                {fine.depositHoldWarning && <><br /><Chip size="small" color="warning" label={strings.F_DEPOSIT_WARNING} /></>}
              </span>
              <span data-label={strings.F_CAR}>{carLabelOf(fine)}</span>
              <span data-label={strings.F_CLIENT}>{clientLabelOf(fine)}<br /><small>{`${strings.F_CONTRACT}: ${contractLabelOf(fine)}`}</small></span>
              <span data-label={strings.F_STATUS}><Chip size="small" color={statusColor(fine.status)} label={statusLabel(fine.status)} /></span>
              <span data-label={strings.F_AMOUNT}>{formatAmount(fine.amount, fine.currency)}</span>
              <span className="agency-invoices__actions">
                {canRecord && (fine.status === bookcarsTypes.FineStatus.Recorded || fine.status === bookcarsTypes.FineStatus.Matched) && (
                  <Button size="small" variant="outlined" disabled={busy} onClick={() => openSuggestions(fine)}>{strings.F_SUGGEST}</Button>
                )}
                {canManage && fine.status === bookcarsTypes.FineStatus.Matched && (
                  <Button
                    size="small"
                    variant="contained"
                    disabled={busy}
                    title={strings.F_DESIGNATE_HINT}
                    onClick={() => { setDesignateTarget(fine); setDesignationProof('') }}
                  >
                    {strings.F_DESIGNATE}
                  </Button>
                )}
                {canManage && fine.status === bookcarsTypes.FineStatus.Matched && (
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={busy}
                    title={strings.F_RECHARGE_HINT}
                    onClick={() => void run(() => FineService.recharge(fine._id as string), strings.F_RECHARGED_OK)}
                  >
                    {strings.F_RECHARGE}
                  </Button>
                )}
                {canManage && fine.status !== bookcarsTypes.FineStatus.Paid && fine.status !== bookcarsTypes.FineStatus.Designated && fine.status !== bookcarsTypes.FineStatus.Dismissed && (
                  <Button size="small" variant="outlined" disabled={busy} onClick={() => void run(() => FineService.markPaid(fine._id as string), strings.F_PAID_OK)}>
                    {strings.F_MARK_PAID}
                  </Button>
                )}
                {canManage && (fine.status === bookcarsTypes.FineStatus.Recorded || fine.status === bookcarsTypes.FineStatus.Matched) && (
                  <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => {
 setDismissTarget(fine); setDismissReason('') 
}}>
                    {strings.F_DISMISS}
                  </Button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {total > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: 'flex-end', mt: 2 }}>
          <Typography variant="body2">{`${(page - 1) * 50 + 1}-${Math.min(page * 50, total)} / ${total}`}</Typography>
          <Button variant="outlined" size="small" disabled={loading || busy || page <= 1} onClick={() => void load(page - 1)}>{commonStrings.PREVIOUS_PAGE}</Button>
          <Button variant="outlined" size="small" disabled={loading || busy || page * 50 >= total} onClick={() => void load(page + 1)}>{commonStrings.NEXT_PAGE}</Button>
        </Box>
      )}

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.F_CREATE_TITLE}</DialogTitle>
        <DialogContent className="agency-invoices__form">
          <FormControl fullWidth size="small">
            <InputLabel>{strings.F_CAR}</InputLabel>
            <Select label={strings.F_CAR} value={carId} onChange={(e) => setCarId(e.target.value)}>
              {cars.map((car) => (
                <MenuItem key={car._id} value={car._id}>{`${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <TextField fullWidth size="small" type="datetime-local" label={strings.F_OCCURRED} value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField fullWidth size="small" type="number" label={strings.F_AMOUNT} value={amount} onChange={(e) => setAmount(e.target.value)} inputProps={{ min: 0 }} />
          <TextField fullWidth size="small" label={strings.F_REFERENCE} value={reference} onChange={(e) => setReference(e.target.value)} />
          <TextField fullWidth size="small" label={strings.F_DOCUMENT} value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} />
          <TextField fullWidth size="small" type="date" label={strings.F_NOTIFICATION} value={notificationDate} onChange={(e) => setNotificationDate(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField fullWidth size="small" type="date" label={strings.F_DEADLINE} value={deadline} onChange={(e) => setDeadline(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField fullWidth size="small" label={strings.F_PLACE} value={place} onChange={(e) => setPlace(e.target.value)} />
          {canManage && (
          <TextField fullWidth size="small" type="number" label={strings.F_ADMIN_FEE} value={adminFee} onChange={(e) => setAdminFee(e.target.value)} inputProps={{ min: 0 }} />
          )}
          <TextField fullWidth size="small" label={strings.F_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={busy || !carId || !occurredAt || !amount} onClick={handleCreate}>{strings.F_CREATE}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!suggestTarget} onClose={() => setSuggestTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.F_SUGGEST_TITLE}</DialogTitle>
        <DialogContent className="agency-invoices__form">
          {suggestions.length === 0 ? (
            <Typography>{strings.F_SUGGEST_NONE}</Typography>
          ) : suggestions.map((suggestion) => (
            <Box key={suggestion.booking} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, py: 1 }}>
              <Box>
                <Typography variant="body2">
                  <strong>{suggestion.reference || suggestion.booking.slice(-8).toUpperCase()}</strong>
                  {` · ${suggestion.companyName || suggestion.driverName || '—'}`}
                </Typography>
                <Typography variant="caption">
                  {`${formatDate(suggestion.from)} → ${formatDate(suggestion.to)} · `}
                  {suggestion.insideWindow ? strings.F_INSIDE : strings.F_OUTSIDE}
                </Typography>
              </Box>
              <Button
                size="small"
                variant={suggestion.insideWindow ? 'contained' : 'outlined'}
                disabled={busy}
                onClick={() => void run(async () => {
                  await FineService.attach(suggestTarget?._id as string, suggestion.booking)
                  setSuggestTarget(null)
                }, strings.F_ATTACHED_OK)}
              >
                {strings.F_ATTACH}
              </Button>
            </Box>
          ))}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSuggestTarget(null)}>{strings.CANCEL}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!designateTarget} onClose={() => setDesignateTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.F_DESIGNATE}</DialogTitle>
        <DialogContent className="agency-invoices__form">
          <Typography variant="body2">{strings.F_DESIGNATE_HINT}</Typography>
          <TextField fullWidth size="small" label={strings.F_DESIGNATION_PROOF} value={designationProof} onChange={(e) => setDesignationProof(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDesignateTarget(null)}>{strings.CANCEL}</Button>
          <Button
            variant="contained"
            disabled={busy}
            onClick={() => void run(async () => {
              await FineService.designate(designateTarget?._id as string, designationProof.trim() || undefined)
              setDesignateTarget(null)
            }, strings.F_DESIGNATED_OK)}
          >
            {strings.F_DESIGNATE}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!dismissTarget} onClose={() => setDismissTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.F_DISMISS}</DialogTitle>
        <DialogContent className="agency-invoices__form">
          <TextField fullWidth size="small" label={strings.F_DISMISS_REASON} value={dismissReason} onChange={(e) => setDismissReason(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDismissTarget(null)}>{strings.CANCEL}</Button>
          <Button
            variant="contained"
            color="error"
            disabled={busy || dismissReason.trim().length < 3}
            onClick={() => void run(async () => {
              await FineService.dismiss(dismissTarget?._id as string, dismissReason.trim())
              setDismissTarget(null)
            }, strings.F_DISMISSED_OK)}
          >
            {strings.F_DISMISS}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

export default FinesPanel
