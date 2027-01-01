import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Rating,
  TextField,
  Typography,
} from '@mui/material'
import Layout from '@/components/Layout'
import * as ReviewService from '@/services/ReviewService'
import { strings } from '@/lang/reviews'

/**
 * R36 gap-hunt #11 (2027-01-01) — agency review moderation.
 * Reviews publish by default; hide requires a reason, is
 * audit-logged, and never edits the customer's text. Unhide
 * restores public visibility.
 */
const Reviews = () => {
  const [rows, setRows] = useState<ReviewService.AgencyReview[]>([])
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [pendingHide, setPendingHide] = useState<ReviewService.AgencyReview | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const load = useCallback(async (nextPage: number, append: boolean) => {
    try {
      setLoading(true)
      setFailed(false)
      const data = await ReviewService.list(nextPage, 20)
      setRows((previous) => (append ? [...previous, ...data.resultData] : data.resultData))
      setPage(data.pageInfo.page)
      setTotalPages(data.pageInfo.totalPages)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(1, false)
  }, [load])

  const replaceRow = (updated: ReviewService.AgencyReview) => {
    setRows((previous) => previous.map((row) => (row._id === updated._id ? updated : row)))
  }

  const confirmHide = async () => {
    if (!pendingHide || !reason.trim() || busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setActionError(false)
    try {
      replaceRow(await ReviewService.hide(pendingHide._id, reason.trim()))
      setPendingHide(null)
      setReason('')
    } catch {
      setActionError(true)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const unhide = async (row: ReviewService.AgencyReview) => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setActionError(false)
    try {
      replaceRow(await ReviewService.unhide(row._id))
    } catch {
      setActionError(true)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Layout strict>
      <div style={{ padding: 16, maxWidth: 900, margin: '0 auto', textAlign: 'start' }}>
        <Typography variant="h5" component="h1">{strings.TITLE}</Typography>
        <Typography variant="body2" color="text.secondary" style={{ marginBottom: 16 }}>
          {strings.SUBTITLE}
        </Typography>
        {actionError && <Alert severity="error" style={{ marginBottom: 12 }}>{strings.ACTION_ERROR}</Alert>}
        {loading && rows.length === 0 && <Typography>{strings.LOADING}</Typography>}
        {!loading && failed && <Alert severity="error">{strings.LOAD_ERROR}</Alert>}
        {!loading && !failed && rows.length === 0 && <Typography>{strings.EMPTY}</Typography>}
        {rows.map((row) => (
          <div
            key={row._id}
            style={{ borderTop: '1px solid #e5e5e5', padding: '12px 0' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Rating value={row.stars} readOnly size="small" />
              <strong>{row.carName}</strong>
              {row.bookingReference && <span>{row.bookingReference}</span>}
              {row.hidden
                ? <Chip size="small" color="warning" label={strings.HIDDEN} />
                : row.published
                  ? <Chip size="small" color="success" label={strings.PUBLISHED} />
                  : <Chip size="small" label={strings.NOT_PUBLISHED} />}
            </div>
            {row.text && (
              <Typography style={{ marginTop: 8, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                {row.text}
              </Typography>
            )}
            <Typography variant="body2" color="text.secondary" style={{ marginTop: 4 }}>
              {row.reviewerName || ''}
              {row.createdAt ? ` · ${new Date(row.createdAt).toLocaleDateString()}` : ''}
            </Typography>
            {row.hidden && (
              <Typography variant="body2" color="text.secondary">
                {strings.HIDDEN_BY}
                {': '}
                {row.hiddenByName || '—'}
                {row.hiddenReason ? ` · ${strings.REASON}: ${row.hiddenReason}` : ''}
              </Typography>
            )}
            <div style={{ marginTop: 8 }}>
              {row.hidden ? (
                <Button type="button" variant="outlined" size="small" disabled={busy} onClick={() => unhide(row)}>
                  {strings.UNHIDE}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outlined"
                  size="small"
                  disabled={busy}
                  onClick={() => {
                    setPendingHide(row)
                    setReason('')
                  }}
                >
                  {strings.HIDE}
                </Button>
              )}
            </div>
          </div>
        ))}
        {page < totalPages && (
          <Button type="button" variant="outlined" disabled={loading} onClick={() => load(page + 1, true)}>
            {strings.LOAD_MORE}
          </Button>
        )}
      </div>
      <Dialog open={!!pendingHide} onClose={() => setPendingHide(null)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.HIDE_TITLE}</DialogTitle>
        <DialogContent>
          {pendingHide?.text && (
            <Typography style={{ marginBottom: 12, overflowWrap: 'anywhere' }}>{pendingHide.text}</Typography>
          )}
          <TextField
            label={strings.HIDE_REASON}
            helperText={strings.HIDE_REASON_HINT}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
            fullWidth
            multiline
            minRows={2}
            inputProps={{ maxLength: 500 }}
          />
        </DialogContent>
        <DialogActions>
          <Button type="button" onClick={() => setPendingHide(null)}>{strings.CANCEL}</Button>
          <Button
            type="button"
            variant="contained"
            disabled={!reason.trim() || busy}
            onClick={confirmHide}
          >
            {strings.CONFIRM_HIDE}
          </Button>
        </DialogActions>
      </Dialog>
    </Layout>
  )
}

export default Reviews
