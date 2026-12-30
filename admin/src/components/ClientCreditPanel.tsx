import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Paper, TextField, Typography } from '@mui/material'
import { strings } from '@/lang/client-credit'
import * as ClientCreditService from '@/services/ClientCreditService'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'

interface Props {
  bookingId: string
  clientId?: string
  supplierId?: string
  onApplied?: () => void
}

/**
 * Autopilot 2026-12-25 — client credit apply panel. Renders nothing
 * when the client has no credit (no clutter on the everyday screen);
 * when a balance exists it shows it with one amount + one tap to
 * apply to this contract's rent. The server caps by balance and by
 * rent still owed, so an over-typed amount can never over-apply.
 */
const ClientCreditPanel = ({ bookingId, clientId, supplierId, onApplied }: Props) => {
  const [balance, setBalance] = useState<number | null>(null)
  const [currency, setCurrency] = useState(env.CURRENCY)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  // Synchronous lock + stable fingerprint key per attempt (same
  // payload replays, edited amount gets a fresh key, reset after
  // success so a genuine second partial still records).
  const busyRef = useRef(false)
  const applyKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })

  const load = useCallback(async () => {
    if (!clientId) return
    try {
      const data = await ClientCreditService.getClientCredit(clientId, supplierId)
      setBalance(data.balance)
      setCurrency(data.currency)
      setAmount(data.balance > 0 ? String(data.balance) : '')
    } catch {
      setBalance(null)
    }
  }, [clientId, supplierId])

  useEffect(() => { void load() }, [load])

  if (!clientId || balance === null || balance <= 0) return null

  const apply = async () => {
    const value = Number(amount)
    if (!Number.isFinite(value) || value <= 0 || busyRef.current) return
    const fingerprint = JSON.stringify({ bookingId, amount: value })
    if (applyKeyRef.current.fingerprint !== fingerprint || !applyKeyRef.current.key) {
      applyKeyRef.current = { fingerprint, key: globalThis.crypto.randomUUID() }
    }
    busyRef.current = true
    setBusy(true)
    try {
      const result = await ClientCreditService.applyClientCredit(bookingId, value, applyKeyRef.current.key, supplierId)
      applyKeyRef.current = { fingerprint: '', key: '' }
      helper.info(result.duplicate ? strings.ALREADY_RECORDED : strings.APPLIED)
      await load()
      onApplied?.()
    } catch (err) {
      helper.error(err)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Paper elevation={10} sx={{ mt: 2, p: 2 }}>
      <Typography variant="h6" component="h2">{strings.TITLE}</Typography>
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {strings.BALANCE.replace('{amount}', String(balance)).replace('{currency}', currency)}
      </Typography>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
        <TextField
          size="small"
          type="number"
          label={strings.AMOUNT}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          inputProps={{ min: 0, max: balance }}
          sx={{ minWidth: 160 }}
        />
        <Button variant="contained" size="small" disabled={busy} onClick={apply}>{strings.APPLY}</Button>
      </div>
    </Paper>
  )
}

export default ClientCreditPanel
