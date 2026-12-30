import React, { useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import { formatAmount } from '@/utils/format'
import { strings } from '@/lang/recurring-obligations'

/**
 * 29 Dec 2026 (loan/import simplicity lane) — import a loan in
 * 3 plain steps, Car-Pro workflow in owner words, original code:
 * 1 vehicle, 2 bank PDF (amortisation table explained, where to
 * get it), 3 check/edit rows then Save. Reading never saves;
 * the disabled Read button always says why. Errors are plain.
 */

interface Props {
  open: boolean
  cars: bookcarsTypes.Car[]
  onClose: () => void
  onSaved: (message: string) => void
}

interface ReviewRow {
  dueDate: string
  instalment: string
  principal: string
  interest: string
  balanceAfter?: number
}

const warningText = (warning: RecurringObligationService.LoanSchedulePreviewWarning): string => {
  switch (warning.code) {
    case 'pdf-no-text': return strings.LOAN_WARN_PDF_NO_TEXT
    case 'no-rows': return strings.LOAN_WARN_NO_ROWS
    case 'split-mismatch': return strings.LOAN_WARN_SPLIT.replace('{date}', warning.detail || '—')
    case 'duplicate-date': return strings.LOAN_WARN_DUPLICATE.replace('{date}', warning.detail || '—')
    case 'no-amount': return strings.LOAN_WARN_NO_AMOUNT.replace('{detail}', warning.detail || '')
    case 'non-positive': return strings.LOAN_WARN_NON_POSITIVE.replace('{detail}', warning.detail || '')
    default: return warning.detail || warning.code
  }
}

const LoanImportDialog = ({ open, cars, onClose, onSaved }: Props) => {
  const [carId, setCarId] = useState('')
  const [lender, setLender] = useState('')
  const [reference, setReference] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [pasteText, setPasteText] = useState('')
  const [markPastPaid, setMarkPastPaid] = useState(true)
  const [rows, setRows] = useState<ReviewRow[] | null>(null)
  const [warnings, setWarnings] = useState<RecurringObligationService.LoanSchedulePreviewWarning[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const reset = () => {
    setCarId('')
    setLender('')
    setReference('')
    setFile(null)
    setPasteText('')
    setMarkPastPaid(true)
    setRows(null)
    setWarnings([])
    setError('')
  }

  const close = () => {
    reset()
    onClose()
  }

  // The disabled button always shows its reason (never grey silence).
  const readBlockedReason = !carId
    ? strings.LOAN_IMPORT_NEED_VEHICLE
    : !file && !pasteText.trim()
      ? strings.LOAN_IMPORT_NEED_PDF
      : ''

  const read = async () => {
    if (readBlockedReason || busy) return
    setBusy(true)
    setError('')
    try {
      const preview = file
        ? await RecurringObligationService.loanImportPreviewPdf(file)
        : await RecurringObligationService.loanImportPreview(pasteText)
      setWarnings(preview.warnings || [])
      setRows((preview.rows || []).map((row) => ({
        dueDate: row.dueDate,
        instalment: String(row.instalment),
        principal: row.principal !== undefined ? String(row.principal) : '',
        interest: row.interest !== undefined ? String(row.interest) : '',
        balanceAfter: row.balanceAfter,
      })))
    } catch {
      setRows(null)
      setError(strings.LOAN_WARN_NO_ROWS)
    } finally {
      setBusy(false)
    }
  }

  const rowProblem = (row: ReviewRow): boolean => {
    const instalment = Number(row.instalment)
    if (!row.dueDate || !(instalment > 0)) return true
    if (row.principal !== '' && row.interest !== '') {
      return Math.abs(Number(row.principal) + Number(row.interest) - instalment) > 0.02
    }
    return false
  }
  const duplicateDates = rows
    ? rows.some((row, i) => rows.findIndex((other) => other.dueDate === row.dueDate) !== i)
    : false
  const canSave = !!rows && rows.length > 0 && !rows.some(rowProblem) && !duplicateDates && !busy
  const total = rows
    ? rows.reduce((sum, row) => sum + (Number(row.instalment) || 0), 0)
    : 0

  const save = async () => {
    if (!canSave || !rows) return
    setBusy(true)
    setError('')
    try {
      const result = await RecurringObligationService.loanImportConfirm({
        car: carId,
        lender: lender.trim() || undefined,
        reference: reference.trim() || undefined,
        markPastPaid,
        rows: rows.map((row) => ({
          dueDate: row.dueDate,
          instalment: Number(row.instalment),
          ...(row.principal !== '' ? { principal: Number(row.principal) } : {}),
          ...(row.interest !== '' ? { interest: Number(row.interest) } : {}),
          ...(row.balanceAfter !== undefined ? { balanceAfter: row.balanceAfter } : {}),
        })),
      })
      const message = strings.LOAN_IMPORT_SAVED
        .replace('{count}', String(result.instalments))
        .replace('{past}', String(result.pastPaidCount))
      reset()
      onSaved(message)
    } catch (err) {
      const detail = (err as { response?: { data?: unknown } })?.response?.data
      const text = typeof detail === 'string' ? detail : ''
      setError(text.includes('LOAN_IMPORT_EXISTS')
        ? strings.LOAN_IMPORT_ERROR_EXISTS
        : text.includes('LOAN_IMPORT_ROW_INVALID')
          ? strings.LOAN_IMPORT_ERROR_ROW
          : strings.LOAN_IMPORT_ERROR_GENERIC)
    } finally {
      setBusy(false)
    }
  }

  const updateRow = (index: number, patch: Partial<ReviewRow>) => {
    setRows((current) => (current
      ? current.map((row, i) => (i === index ? { ...row, ...patch } : row))
      : current))
  }

  return (
    <Dialog open={open} onClose={() => !busy && close()} fullWidth maxWidth="sm">
      <DialogTitle>{strings.LOAN_IMPORT}</DialogTitle>
      <DialogContent className="agency-maintenance__form">
        {error && <Alert severity="error">{error}</Alert>}
        <Typography component="h3">{strings.LOAN_IMPORT_STEP1}</Typography>
        <TextField
          select
          fullWidth
          label={strings.FIELD_CAR}
          value={carId}
          onChange={(e) => setCarId(e.target.value)}
        >
          {cars.map((car) => (
            <MenuItem key={car._id} value={car._id}>
              {car.name}{car.licensePlate ? ` (${car.licensePlate})` : ''}
            </MenuItem>
          ))}
        </TextField>
        <TextField fullWidth label={strings.LOAN_IMPORT_LENDER} value={lender} onChange={(e) => setLender(e.target.value)} />
        <TextField fullWidth label={strings.LOAN_IMPORT_REFERENCE} value={reference} onChange={(e) => setReference(e.target.value)} />

        <Typography component="h3" sx={{ mt: 2 }}>{strings.LOAN_IMPORT_STEP2}</Typography>
        <p className="agency-maintenance__hint">{strings.LOAN_IMPORT_WHAT}</p>
        <Button variant="outlined" component="label" fullWidth>
          {file ? file.name : strings.LOAN_IMPORT_CHOOSE_PDF}
          <input
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(e) => {
              setFile(e.target.files?.[0] || null)
              setRows(null)
            }}
          />
        </Button>
        <TextField
          fullWidth
          label={strings.LOAN_IMPORT_OR_PASTE}
          placeholder={strings.LOAN_IMPORT_PLACEHOLDER}
          value={pasteText}
          onChange={(e) => {
            setPasteText(e.target.value)
            setRows(null)
          }}
          multiline
          minRows={3}
          slotProps={{ htmlInput: { dir: 'ltr' } }}
        />
        <FormControlLabel
          control={(
            <Switch
              checked={markPastPaid}
              onChange={(e) => setMarkPastPaid(e.target.checked)}
            />
          )}
          label={strings.LOAN_IMPORT_MARK_PAST}
        />
        <p className="agency-maintenance__hint">{strings.LOAN_IMPORT_MARK_PAST_HELP}</p>
        <Button
          variant="contained"
          fullWidth
          disabled={busy || !!readBlockedReason}
          onClick={() => void read()}
        >
          {busy && !rows ? strings.LOAN_IMPORT_READING : strings.LOAN_IMPORT_READ}
        </Button>
        {readBlockedReason && (
          <p className="agency-maintenance__hint" role="note">{readBlockedReason}</p>
        )}

        {rows !== null && (
          <>
            <Typography component="h3" sx={{ mt: 2 }}>{strings.LOAN_IMPORT_STEP3}</Typography>
            <p className="agency-maintenance__hint">{strings.LOAN_IMPORT_REVIEW_HELP}</p>
            {warnings.map((warning, i) => (
              <Alert key={`${warning.code}-${i}`} severity="warning" sx={{ mt: 1 }}>
                {warningText(warning)}
              </Alert>
            ))}
            {duplicateDates && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                {strings.LOAN_WARN_DUPLICATE.replace('{date}', '—')}
              </Alert>
            )}
            <Typography sx={{ mt: 1 }}>
              {strings.LOAN_IMPORT_TOTAL
                .replace('{count}', String(rows.length))
                .replace('{total}', formatAmount(total))
                .replace('{from}', rows[0]?.dueDate || '—')
                .replace('{to}', rows[rows.length - 1]?.dueDate || '—')}
            </Typography>
            <div style={{ overflowX: 'auto' }}>
              {rows.map((row, index) => (
                <div
                  key={`${index}-${row.dueDate}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(130px,1.2fr) repeat(3,minmax(90px,1fr)) auto',
                    gap: 6,
                    alignItems: 'center',
                    marginTop: 6,
                    minWidth: 480,
                  }}
                >
                  <TextField
                    size="small"
                    type="date"
                    label={strings.LOAN_IMPORT_COL_DATE}
                    value={row.dueDate}
                    error={rowProblem(row)}
                    onChange={(e) => updateRow(index, { dueDate: e.target.value })}
                    slotProps={{ inputLabel: { shrink: true } }}
                  />
                  <TextField
                    size="small"
                    type="number"
                    label={strings.LOAN_IMPORT_COL_INSTALMENT}
                    value={row.instalment}
                    error={rowProblem(row)}
                    onChange={(e) => updateRow(index, { instalment: e.target.value })}
                    slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
                  />
                  <TextField
                    size="small"
                    type="number"
                    label={strings.LOAN_IMPORT_COL_CAPITAL}
                    value={row.principal}
                    onChange={(e) => updateRow(index, { principal: e.target.value })}
                    slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
                  />
                  <TextField
                    size="small"
                    type="number"
                    label={strings.LOAN_IMPORT_COL_INTEREST}
                    value={row.interest}
                    onChange={(e) => updateRow(index, { interest: e.target.value })}
                    slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
                  />
                  <Button
                    size="small"
                    onClick={() => setRows(rows.filter((_, i) => i !== index))}
                  >
                    {strings.LOAN_IMPORT_REMOVE_ROW}
                  </Button>
                </div>
              ))}
            </div>
          </>
        )}
      </DialogContent>
      <DialogActions className="agency-maintenance__dialog-actions">
        <Button onClick={close} disabled={busy}>{strings.CLOSE}</Button>
        {rows !== null && (
          <Button variant="contained" disabled={!canSave} onClick={() => void save()}>
            {strings.LOAN_IMPORT_CONFIRM}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}

export default LoanImportDialog
