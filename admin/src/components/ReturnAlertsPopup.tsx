import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import * as BookingService from '@/services/BookingService'
import { strings } from '@/lang/return-alerts'
import { formatAmount, formatDateTime as formatAgencyDateTime } from '@/utils/format'
import { normalizeWhatsAppPhone } from '@/utils/whatsapp'

/**
 * P0 2026-12-18 — aggregated return-alert popup (ManageBookings).
 * Polls the agency-shared return alerts; ack/snooze/contact outcomes
 * are shared by the whole agency. Call/WhatsApp log the contact,
 * Extend/Return open the booking (amend / return flow live there).
 */
const ReturnAlertsPopup = () => {
  const navigate = useNavigate()
  const [alerts, setAlerts] = useState<BookingService.ReturnAlertRow[]>([])
  const [dismissedKey, setDismissedKey] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await BookingService.getReturnAlerts()
      setAlerts(res.alerts || [])
    } catch {
      // Polling surface: a failed poll keeps the last state, never blocks the page.
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = globalThis.setInterval(() => {
 void load() 
}, 60000)
    return () => globalThis.clearInterval(timer)
  }, [load])

  const key = alerts.map((a) => `${a._id}:${a.stage}`).join(',')
  const open = alerts.length > 0 && key !== dismissedKey
  // Always render Dialog, toggle open: mounting already-open makes MUI aria-hide #root while focused page button retains focus.

  const stageLabel = (stage: string) => stage === 'late' ? strings.LATE : stage === 'returnDay' ? strings.RETURN_DAY : strings.TOMORROW
  const outcome = () => {
    const value = globalThis.prompt(strings.OUTCOME_PROMPT) || ''
    return value.trim()
  }
  const act = async (fn: () => Promise<unknown>) => {
    try {
 await fn() 
} catch { /* reload below shows truth */ }
    await load()
  }

  return (
    <Dialog open={open} onClose={() => setDismissedKey(key)} maxWidth="sm" fullWidth>
      <DialogTitle>{`${strings.TITLE} (${alerts.length})`}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          {alerts.map((alert) => (
            <Alert key={alert._id} severity={alert.stage === 'late' ? 'error' : alert.stage === 'returnDay' ? 'warning' : 'info'}>
              <Typography variant="subtitle2">
                {`${stageLabel(alert.stage)} · ${alert.reference} · ${alert.car || ''} · ${alert.clientName || ''}${alert.clientPhone ? ` · ${alert.clientPhone}` : ''}`}
              </Typography>
              <Typography variant="body2">
                {`${formatAgencyDateTime(alert.returnAt)} · ${strings.BALANCE.replace('{amount}', formatAmount(alert.cashToCollect))}`}
              </Typography>
              <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ mt: 1 }}>
                {alert.clientPhone && (
                  <Button size="small" variant="outlined" onClick={() => {
                    void act(() => BookingService.contactLogReturnAlert(alert.bookingId, 'call', 'called from return alert'))
                    globalThis.location.href = `tel:${alert.clientPhone?.replace(/[^+\d]/g, '')}`
                  }}>{strings.CALL}</Button>
                )}
                {alert.clientPhone && (() => {
                  // R29 (gap-hunt #6): route through the house
                  // normaliser like every other wa.me action - a
                  // local-format 06... number must open
                  // wa.me/2126..., and an implausible number
                  // disables the button instead of a dead tab.
                  const waPhone = normalizeWhatsAppPhone(alert.clientPhone)
                  return (
                    <Button size="small" variant="outlined" disabled={!waPhone} title={waPhone ? undefined : strings.WA_NO_PHONE} onClick={() => {
                      if (!waPhone) {
                        return
                      }
                      void act(() => BookingService.contactLogReturnAlert(alert.bookingId, 'whatsapp', 'WhatsApp from return alert'))
                      globalThis.open(`https://wa.me/${waPhone}`, '_blank')
                    }}>{strings.WHATSAPP}</Button>
                  )
                })()}
                <Button size="small" variant="outlined" onClick={() => navigate(`/update-booking?b=${alert.bookingId}`)}>{strings.EXTEND}</Button>
                <Button size="small" variant="outlined" onClick={() => navigate(`/update-booking?b=${alert.bookingId}`)}>{strings.RETURN}</Button>
                <Button size="small" variant="contained" onClick={() => {
                  const value = outcome()
                  if (value) {
void act(() => BookingService.ackReturnAlert(alert.bookingId, value))
}
                }}>{strings.ACK}</Button>
                <Button size="small" onClick={() => {
 void act(() => BookingService.snoozeReturnAlert(alert.bookingId, 60)) 
}}>{strings.SNOOZE}</Button>
              </Stack>
            </Alert>
          ))}
          <Typography variant="caption">{strings.BUFFER_NOTE}</Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button autoFocus onClick={() => setDismissedKey(key)}>OK</Button>
      </DialogActions>
    </Dialog>
  )
}

export default ReturnAlertsPopup
