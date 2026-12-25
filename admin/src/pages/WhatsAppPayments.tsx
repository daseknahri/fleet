import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material'
import {
  DataGrid,
  GridColDef,
  GridRenderCellParams,
} from '@mui/x-data-grid'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import env from '@/config/env.config'
import { strings } from '@/lang/whatsapp-payments'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as commonStrings } from '@/lang/common'
import * as helper from '@/utils/helper'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import { formatAmount, formatDate, formatDateTime } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'

import '@/assets/css/dashboard.css'
import '@/assets/css/whatsapp-payments.css'

/**
 * WhatsApp payment flow — staff confirmation queue. Each row is a
 * customer-declared bank transfer (proof sent over WhatsApp) waiting
 * for staff to confirm receipt or mark it not received with a reason.
 * Confirm posts the payment through the existing ledger confirm path;
 * the booking status then follows the ledger.
 */
const WhatsAppPayments = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canReadPayments = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ReadPayments)
  const canRecordPayments = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.RecordPayments)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [rows, setRows] = useState<bookcarsTypes.WhatsAppPaymentQueueRow[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [paginationModel, setPaginationModel] = useState({ page: 0, pageSize: 50 })
  const [loading, setLoading] = useState(true)
  const [pendingRow, setPendingRow] = useState<bookcarsTypes.WhatsAppPaymentQueueRow | null>(null)
  const [decision, setDecision] = useState<'confirm' | 'reject'>('confirm')
  const [reason, setReason] = useState('')
  const [receivedAmount, setReceivedAmount] = useState('')
  const [busy, setBusy] = useState(false)
  // Synchronous lock: state-only busy lets a same-tick double tap
  // fire confirm/reject twice (form-error sweep 23 Dec).
  const busyRef = useRef(false)

  const reasonValid = reason.trim().length >= 3 && reason.trim().length <= 1000

  const fetchData = useCallback(async (page: number, pageSize: number) => {
    try {
      setLoading(true)
      const data = await RentalPaymentService.whatsappQueue(page + 1, pageSize)
      setRows(data.rows || [])
      setRowCount(data.total ?? data.count ?? (data.rows || []).length)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // QA 12 Dec — never fire the queue request for a role that cannot
    // read payments (403 console error behind the AccessDenied state).
    if (user && agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadPayments)) {
      fetchData(paginationModel.page, paginationModel.pageSize)
    } else if (user && agencyPermissions?.loaded) {
      setLoading(false)
    }
  }, [user, paginationModel, fetchData, agencyPermissions])

  const openDecide = (row: bookcarsTypes.WhatsAppPaymentQueueRow, _decision: 'confirm' | 'reject') => {
    setPendingRow(row)
    setDecision(_decision)
    setReason('')
    setReceivedAmount('')
  }

  const handleConfirm = async () => {
    if (busyRef.current || !pendingRow?.payment._id || (decision === 'reject' && !reasonValid)) {
      return
    }
    busyRef.current = true
    setBusy(true)
    try {
      if (decision === 'confirm') {
        const corrected = receivedAmount.trim() ? Number(receivedAmount) : undefined
        if (corrected !== undefined && !isMoneyValue(receivedAmount)) {
          helper.error(undefined, strings.RECEIVED_AMOUNT)
          return
        }
        await RentalPaymentService.confirm(pendingRow.payment._id, corrected)
        helper.info(strings.CONFIRMED)
      } else {
        await RentalPaymentService.rejectWhatsApp(pendingRow.payment._id, reason.trim())
        helper.info(strings.REJECTED)
      }
      await fetchData(paginationModel.page, paginationModel.pageSize)
      setPendingRow(null)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
      // Refusal means the row is stale (already decided elsewhere):
      // reload so the dead action disappears instead of repeating.
      await fetchData(paginationModel.page, paginationModel.pageSize)
      setPendingRow(null)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const columns: GridColDef<bookcarsTypes.WhatsAppPaymentQueueRow>[] = [
    {
      field: 'reference',
      headerName: strings.REFERENCE,
      flex: 1,
      minWidth: 130,
      valueGetter: (_value, row) => row.bookingReference || '',
    },
    {
      field: 'driver',
      headerName: strings.DRIVER,
      flex: 1.2,
      minWidth: 170,
      valueGetter: (_value, row) => (row.driverPhone ? `${row.driverName || ''} (${row.driverPhone})` : row.driverName || ''),
    },
    {
      field: 'car',
      headerName: strings.CAR,
      flex: 1.1,
      minWidth: 160,
      valueGetter: (_value, row) => row.carName || '',
    },
    {
      field: 'pickup',
      headerName: strings.PICKUP,
      flex: 1,
      valueGetter: (_value, row) => (row.pickupAt ? formatDate(row.pickupAt) : ''),
    },
    {
      field: 'declared',
      headerName: strings.DECLARED,
      flex: 1,
      valueGetter: (_value, row) => (row.payment.createdAt ? formatDateTime(row.payment.createdAt) : ''),
    },
    {
      field: 'amount',
      headerName: strings.AMOUNT,
      flex: 0.8,
      minWidth: 120,
      align: 'right',
      headerAlign: 'right',
      valueGetter: (_value, row) => formatAmount(Number(row.payment.amount), row.payment.currency || row.currency),
    },
    {
      field: 'outstanding',
      headerName: strings.OUTSTANDING,
      flex: 0.8,
      minWidth: 130,
      align: 'right',
      headerAlign: 'right',
      valueGetter: (_value, row) => formatAmount(Number(row.outstandingBalance), row.currency),
    },
    {
      field: 'review',
      headerName: strings.REVIEW,
      flex: 1.2,
      valueGetter: (_value, row) => (row.needsReview ? `${row.payment.status === bookcarsTypes.RentalPaymentStatus.RefundOwed ? strings.REFUND_OWED : row.stale ? strings.STALE : strings.REVIEW}: ${row.reviewReason || ''}` : ''),
    },
    {
      field: 'actions',
      headerName: commonStrings.ACTIONS,
      width: 320,
      sortable: false,
      renderCell: (params: GridRenderCellParams<bookcarsTypes.WhatsAppPaymentQueueRow>) => (
        <>
          {canRecordPayments && (
            <>
              {params.row.payment.status !== bookcarsTypes.RentalPaymentStatus.RefundOwed && (
                <Button size="small" variant="contained" className="btn-primary" onClick={() => openDecide(params.row, 'confirm')}>
                  {strings.CONFIRM}
                </Button>
              )}
              <Button size="small" variant="contained" className="btn-secondary" onClick={() => openDecide(params.row, 'reject')} style={{ marginLeft: 8 }}>
                {strings.REJECT}
              </Button>
            </>
          )}
          <Button
            size="small"
            variant="text"
            onClick={() => navigate(`/update-booking?b=${typeof params.row.payment.booking === 'string' ? params.row.payment.booking : params.row.payment.booking?._id}`)}
          >
            {strings.VIEW_BOOKING}
          </Button>
        </>
      ),
    },
  ]

  return (
    <Layout onLoad={setUser} strict>
      {user && (
        <div className="agency-dashboard">
          <div className="agency-dashboard__heading">
            <Typography component="h1" className="agency-dashboard__title">{strings.TITLE}<HelpIcon text={helpStrings.HELP_WHATSAPP_CONFIRM} /></Typography>
          </div>
          {!canReadPayments ? (
            <AccessDenied />
          ) : rows.length === 0 && !loading ? (
            <div className="ga-empty whatsapp-empty">
              <strong>{strings.EMPTY}</strong>
            </div>
          ) : (
            <>
            <div className="whatsapp-cards">
              {rows.map((row) => (
                <article key={row.payment._id} className="whatsapp-card">
                  <div className="whatsapp-card__head">
                    <div>
                      <strong>{row.bookingReference || '—'}</strong>
                      <span>{row.driverName || ''}{row.driverPhone ? ` · ${row.driverPhone}` : ''}</span>
                    </div>
                    <span className="ga-status ga-status--warning">{commonStrings.BOOKING_STATUS_PENDING}</span>
                  </div>
                  <div className="whatsapp-card__meta">
                    <span>{row.carName || ''}</span>
                    <span>{`${strings.PICKUP}: ${row.pickupAt ? formatDate(row.pickupAt) : '—'}`}</span>
                    <span>{`${strings.DECLARED}: ${row.payment.createdAt ? formatDateTime(row.payment.createdAt) : '—'}`}</span>
                    {row.needsReview && <span className="whatsapp-card__review">{row.reviewReason || strings.REVIEW}</span>}
                  </div>
                  <div className="whatsapp-card__money">
                    <span>{strings.AMOUNT}<strong>{formatAmount(Number(row.payment.amount), row.payment.currency || row.currency)}</strong></span>
                    <span>{strings.OUTSTANDING}<strong>{formatAmount(Number(row.outstandingBalance), row.currency)}</strong></span>
                  </div>
                  <div className="whatsapp-card__actions">
                    <Button variant="text" onClick={() => navigate(`/update-booking?b=${typeof row.payment.booking === 'string' ? row.payment.booking : row.payment.booking?._id}`)}>
                      {strings.VIEW_BOOKING}
                    </Button>
                    {canRecordPayments && row.payment.status !== bookcarsTypes.RentalPaymentStatus.RefundOwed && (
                      <Button variant="contained" onClick={() => openDecide(row, 'confirm')}>{strings.CONFIRM}</Button>
                    )}
                    {canRecordPayments && (
                      <Button variant="outlined" color="error" onClick={() => openDecide(row, 'reject')}>{strings.REJECT}</Button>
                    )}
                  </div>
                </article>
              ))}
            </div>
            <div className="whatsapp-grid">
            <DataGrid
              getRowId={(row: bookcarsTypes.WhatsAppPaymentQueueRow): string => row.payment._id as string}
              columns={columns}
              rows={rows}
              loading={loading}
              paginationMode="server"
              rowCount={rowCount}
              paginationModel={paginationModel}
              onPaginationModelChange={setPaginationModel}
              pageSizeOptions={[env.PAGE_SIZE, 50, 100]}
              disableRowSelectionOnClick
              getRowHeight={() => 'auto'}
            />
            </div>
            </>
          )}
          <Dialog maxWidth="sm" fullWidth open={!!pendingRow} onClose={() => {
            if (!busy) {
              setPendingRow(null)
            }
          }}>
            <DialogTitle className="dialog-header">
              {decision === 'confirm' ? strings.CONFIRM_TITLE : strings.REJECT_TITLE}
            </DialogTitle>
            <DialogContent>
              {decision === 'confirm' && pendingRow && (
                <>
                  <Typography>
                    {strings.CONFIRM_BODY
                      .replace('{amount}', `${pendingRow.payment.amount} ${pendingRow.payment.currency || pendingRow.currency}`)
                      .replace('{reference}', pendingRow.bookingReference || '')}
                  </Typography>
                  <TextField
                    label={strings.RECEIVED_AMOUNT}
                    fullWidth
                    type="number"
                    value={receivedAmount}
                    onChange={(e) => setReceivedAmount(e.target.value)}
                    margin="normal"
                  />
                </>
              )}
              {decision === 'reject' && (
                <TextField
                  label={strings.REJECT_REASON}
                  fullWidth
                  multiline
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  error={reason.length > 0 && !reasonValid}
                  margin="normal"
                />
              )}
            </DialogContent>
            <DialogActions className="dialog-actions">
              <Button onClick={() => setPendingRow(null)} variant="contained" className="btn-secondary" disabled={busy}>
                {commonStrings.CANCEL}
              </Button>
              <Button
                onClick={handleConfirm}
                variant="contained"
                color={decision === 'reject' ? 'error' : 'primary'}
                disabled={busy || (decision === 'reject' && !reasonValid)}
              >
                {decision === 'confirm' ? strings.CONFIRM : strings.REJECT}
              </Button>
            </DialogActions>
          </Dialog>
        </div>
      )}
    </Layout>
  )
}

export default WhatsAppPayments
