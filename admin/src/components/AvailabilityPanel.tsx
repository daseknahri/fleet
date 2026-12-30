import React, { useCallback, useEffect, useState } from 'react'
import {
  Button,
  FormControl,
  InputLabel,
  MenuItem,
  OutlinedInput,
  Paper,
  Select,
  TextField,
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/availability'
import * as helper from '@/utils/helper'
import * as AvailabilityService from '@/services/AvailabilityService'
import * as CarService from '@/services/CarService'

interface AvailabilityPanelProps {
  supplierId: string
}

const day = (value: Date | string): string => new Date(value).toISOString().slice(0, 10)

/**
 * R36 (gap-hunt #1 + #3) - Settings panel: agency closure /
 * per-car date blocks CRUD (with the existing-booking overlap
 * warning) and the consented waitlist / abandoned-reminder
 * demand list. Deleting a block notifies the waitlist once
 * (backend claim).
 */
const AvailabilityPanel = ({ supplierId }: AvailabilityPanelProps) => {
  const [blocks, setBlocks] = useState<bookcarsTypes.DateBlock[]>([])
  const [entries, setEntries] = useState<bookcarsTypes.WaitlistEntry[]>([])
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  const [scope, setScope] = useState<'agency' | 'car'>('agency')
  const [car, setCar] = useState('')
  const [reason, setReason] = useState('closure')
  const [label, setLabel] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [warnings, setWarnings] = useState<bookcarsTypes.DateBlockResult['overlappingBookings']>([])

  const reload = useCallback(async () => {
    try {
      const [blockRows, entryRows] = await Promise.all([
        AvailabilityService.listDateBlocks(),
        AvailabilityService.listWaitlistEntries().catch(() => []),
      ])
      setBlocks(blockRows || [])
      setEntries(entryRows || [])
    } catch (err) {
      helper.error(err)
    }
  }, [])

  useEffect(() => {
    void reload()
    CarService.getCars('', { suppliers: [supplierId] }, 1, 200)
      .then((result) => {
        const rows = (result as unknown as { resultData?: bookcarsTypes.Car[] }[])?.[0]?.resultData
        setCars(rows || [])
      })
      .catch(() => setCars([]))
  }, [reload, supplierId])

  const carName = (id?: string): string => cars.find((row) => row._id === id)?.name || id || ''

  const reasonLabel = (value: string): string => ({
    closure: strings.REASON_CLOSURE,
    maintenance: strings.REASON_MAINTENANCE,
    ownerUse: strings.REASON_OWNER_USE,
    other: strings.REASON_OTHER,
  }[value] || value)

  const statusLabel = (value: string): string => ({
    pending: strings.STATUS_PENDING,
    notified: strings.STATUS_NOTIFIED,
    expired: strings.STATUS_EXPIRED,
    reminded: strings.STATUS_REMINDED,
  }[value] || value)

  const onCreate = async () => {
    try {
      const result = await AvailabilityService.createDateBlock({
        scope,
        car: scope === 'car' ? car : undefined,
        reason,
        label: label || undefined,
        from: new Date(`${from}T00:00:00`),
        to: new Date(`${to}T23:59:59`),
      })
      setWarnings(result.overlappingBookings || [])
      helper.info(strings.CREATED)
      await reload()
    } catch (err) {
      helper.error(err)
    }
  }

  const onDeleteBlock = async (id: string) => {
    try {
      await AvailabilityService.deleteDateBlock(id)
      helper.info(strings.DELETED)
      await reload()
    } catch (err) {
      helper.error(err)
    }
  }

  const onDeleteEntry = async (id: string) => {
    try {
      await AvailabilityService.deleteWaitlistEntry(id)
      await reload()
    } catch (err) {
      helper.error(err)
    }
  }

  return (
    <>
      <Paper className="settings-net settings-net-wrapper" elevation={10}>
        <h2 className="settings-form-title">{strings.TITLE}</h2>
        <p>{strings.DESC}</p>
        {blocks.length === 0 && <p>{strings.EMPTY}</p>}
        {blocks.map((block) => (
          <div key={block._id} className="availability-block-row">
            <span>
              {block.scope === 'agency' ? strings.SCOPE_AGENCY : `${strings.SCOPE_CAR}: ${carName(block.car)}`}
              {` · ${reasonLabel(block.reason)}`}
              {block.label ? ` · ${block.label}` : ''}
              {` · ${day(block.from)} → ${day(block.to)}`}
            </span>
            <Button size="small" color="error" onClick={() => onDeleteBlock(block._id)}>
              {strings.DELETE}
            </Button>
          </div>
        ))}
        <FormControl fullWidth margin="dense">
          <InputLabel id="date-block-scope-label">{strings.SCOPE}</InputLabel>
          <Select
            labelId="date-block-scope-label"
            label={strings.SCOPE}
            value={scope}
            onChange={(e) => {
              const next = e.target.value as 'agency' | 'car'
              setScope(next)
              setReason(next === 'agency' ? 'closure' : 'maintenance')
            }}
          >
            <MenuItem value="agency">{strings.SCOPE_AGENCY}</MenuItem>
            <MenuItem value="car">{strings.SCOPE_CAR}</MenuItem>
          </Select>
        </FormControl>
        {scope === 'car' && (
          <FormControl fullWidth margin="dense">
            <InputLabel id="date-block-car-label">{strings.CAR}</InputLabel>
            <Select
              labelId="date-block-car-label"
              label={strings.CAR}
              value={car}
              onChange={(e) => setCar(e.target.value)}
            >
              {cars.map((row) => (
                <MenuItem key={row._id} value={row._id}>
                  {row.name}
                  {row.licensePlate ? ` (${row.licensePlate})` : ''}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        )}
        <FormControl fullWidth margin="dense">
          <InputLabel id="date-block-reason-label">{strings.REASON}</InputLabel>
          <Select
            labelId="date-block-reason-label"
            label={strings.REASON}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          >
            <MenuItem value="closure">{strings.REASON_CLOSURE}</MenuItem>
            <MenuItem value="maintenance">{strings.REASON_MAINTENANCE}</MenuItem>
            <MenuItem value="ownerUse">{strings.REASON_OWNER_USE}</MenuItem>
            <MenuItem value="other">{strings.REASON_OTHER}</MenuItem>
          </Select>
        </FormControl>
        <FormControl fullWidth margin="dense">
          <InputLabel htmlFor="date-block-label">{strings.LABEL}</InputLabel>
          <OutlinedInput
            id="date-block-label"
            label={strings.LABEL}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </FormControl>
        <TextField
          fullWidth
          margin="dense"
          type="date"
          label={strings.FROM}
          InputLabelProps={{ shrink: true }}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <TextField
          fullWidth
          margin="dense"
          type="date"
          label={strings.TO}
          InputLabelProps={{ shrink: true }}
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        {warnings.length > 0 && (
          <div className="availability-overlap-warning">
            <p>{strings.OVERLAP_WARNING}</p>
            {warnings.map((warning) => (
              <p key={warning.bookingId}>
                {warning.reference || warning.bookingId}
                {` · ${day(warning.from)} → ${day(warning.to)}`}
              </p>
            ))}
          </div>
        )}
        <div className="buttons">
          <Button
            variant="contained"
            className="btn-primary btn-margin-bottom"
            size="small"
            disabled={!from || !to || (scope === 'car' && !car)}
            onClick={onCreate}
          >
            {strings.ADD}
          </Button>
        </div>
      </Paper>

      <Paper className="settings-net settings-net-wrapper" elevation={10}>
        <h2 className="settings-form-title">{strings.WAITLIST_TITLE}</h2>
        <p>{strings.WAITLIST_DESC}</p>
        {entries.length === 0 && <p>{strings.WAITLIST_EMPTY}</p>}
        {entries.map((entry) => (
          <div key={entry._id} className="availability-waitlist-row">
            <span>
              {entry.source === 'waitlist' ? strings.SOURCE_WAITLIST : strings.SOURCE_ABANDONED}
              {` · ${entry.contactType === 'whatsapp' ? 'WhatsApp' : strings.CONTACT}: ${entry.contact}`}
              {entry.car?.name ? ` · ${entry.car.name}` : ''}
              {` · ${strings.DATES}: ${day(entry.from)} → ${day(entry.to)}`}
              {` · ${statusLabel(entry.status)}`}
              {entry.notifyChannel === 'whatsapp-manual' ? ` · ${strings.WHATSAPP_MANUAL}` : ''}
            </span>
            <Button size="small" color="error" onClick={() => onDeleteEntry(entry._id)}>
              {strings.DELETE}
            </Button>
          </div>
        ))}
      </Paper>
    </>
  )
}

export default AvailabilityPanel
