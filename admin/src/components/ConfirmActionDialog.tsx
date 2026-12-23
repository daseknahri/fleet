import React, { useEffect, useRef, useState } from 'react'
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material'
import { strings } from '@/lang/action-feedback'

export interface ConfirmActionRequest {
  title: string
  body: string
  confirmLabel?: string
  danger?: boolean
  requireReason?: boolean
  onConfirm: (reason: string) => Promise<void>
}

interface Props {
  request: ConfirmActionRequest | null
  onClose: () => void
  /** Called with a success message in words after onConfirm resolves. */
  onSuccess?: (message: string) => void
  successMessage?: string
}

// R15 — one shared confirmation for money / irreversible actions:
// summary in words, optional required reason, busy state, and the
// error stays inside the dialog next to the action (never a toast
// behind the modal). Success is reported in words by the caller.
const ConfirmActionDialog = ({ request, onClose, onSuccess, successMessage }: Props) => {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  // Synchronous lock: state-only busy lets a same-tick double tap
  // confirm twice (form-error sweep 23 Dec, central amplifier).
  const busyRef = useRef(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setReason('')
    setError('')
    setBusy(false)
    busyRef.current = false
  }, [request])

  if (!request) {
    return null
  }

  const reasonInvalid = !!request.requireReason && reason.trim().length < 3

  const confirm = async () => {
    if (busyRef.current || reasonInvalid) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await request.onConfirm(reason.trim())
      onClose()
      if (onSuccess) {
        onSuccess(successMessage || strings.SUCCESS_GENERIC)
      }
    } catch (err) {
      const code = (err as { code?: string })?.code
      const data = (err as { response?: { data?: unknown } })?.response?.data
      setError(code === 'ECONNABORTED' || code === 'ETIMEDOUT'
        ? strings.TIMEOUT_CHECK
        : typeof data === 'string' && data.trim() ? data.trim() : (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string' ? (data as { message: string }).message : strings.LOAD_FAILED_RETRY))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>{request.title}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: 1 }}>
        <Typography>{request.body}</Typography>
        {request.requireReason && (
          <TextField
            autoFocus
            label={strings.REASON_REQUIRED}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            multiline
            minRows={2}
            error={reason.length > 0 && reasonInvalid}
          />
        )}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus={!request.requireReason} onClick={onClose} disabled={busy}>{strings.CANCEL}</Button>
        <Button
          variant="contained"
          color={request.danger ? 'error' : 'primary'}
          onClick={confirm}
          disabled={busy || reasonInvalid}
        >
          {busy ? strings.WORKING : request.confirmLabel || strings.CONFIRM}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

export default ConfirmActionDialog
