import React, { useEffect, useState } from 'react'
import { Button, FormControl, InputLabel, MenuItem, Paper, Select, TextField, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/setting'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as commonStrings } from '@/lang/common'
import { strings as deliveryStrings } from '@/lang/delivery'
import * as AgencyReturnSettingsService from '@/services/AgencyReturnSettingsService'
import * as helper from '@/utils/helper'
import { returnRatesValid } from '@/utils/formValidation'

interface Props {
  supplierId: string
}

/**
 * GA-PAR-06: "Return & settlement rates" section. Home choice (recorded):
 * the UpdateSupplier (agency profile) page — that is the surface agency
 * owners actually use for agency-level settings (PAR-01 fiscal identity
 * lives there); the admin Settings page edits the GLOBAL Setting singleton
 * for platform admins only and must not be used for per-agency rates.
 * This form edits only the per-agency AgencyReturnSettings document.
 */
const ReturnSettingsForm = ({ supplierId }: Props) => {
  const [form, setForm] = useState({ includedKmPerDay: '', extraKmPrice: '', fuelPricePerLitre: '', washFee: '', defaultDeposit: '', lateFeePerHour: '', lateFeePerDay: '', oneWayFee: '', deliveryFee: '', collectionFee: '', noShowFeeAmount: '', turnaroundMinutes: '' })
  const [busy, setBusy] = useState(false)
  // Inspection proof mode agency default (23 Dec 2026); '' = legacy
  // default (photo required, video optional).
  const [proofMode, setProofMode] = useState('')
  const [proofNoneReason, setProofNoneReason] = useState('')

  useEffect(() => {
    let cancelled = false
    AgencyReturnSettingsService.getAgencyReturnSettings(supplierId)
      .then((settings) => {
        if (!cancelled && settings) {
          setForm({
            includedKmPerDay: settings.includedKmPerDay?.toString() || '',
            extraKmPrice: settings.extraKmPrice?.toString() || '',
            fuelPricePerLitre: settings.fuelPricePerLitre?.toString() || '',
            washFee: settings.washFee?.toString() || '',
            defaultDeposit: settings.defaultDeposit?.toString() || '',
            lateFeePerHour: settings.lateFeePerHour?.toString() || '',
            lateFeePerDay: settings.lateFeePerDay?.toString() || '',
            oneWayFee: settings.oneWayFee?.toString() || '',
            deliveryFee: settings.deliveryFee?.toString() || '',
            collectionFee: settings.collectionFee?.toString() || '',
            noShowFeeAmount: settings.noShowFeeAmount?.toString() || '',
            turnaroundMinutes: settings.turnaroundMinutes?.toString() || '',
          })
          setProofMode(settings.inspectionProofMode || '')
          setProofNoneReason(settings.inspectionProofNoneReason || '')
        }
      })
      .catch(() => { /* empty settings are a valid state */ })
    return () => { cancelled = true }
  }, [supplierId])

  const save = async () => {
    // E2E-A: negative/NaN/huge rates refuse here, not at the API.
    if (!returnRatesValid(Object.values(form))) {
      helper.error(commonStrings.FIELD_NOT_VALID)
      return
    }
    if (proofMode === bookcarsTypes.InspectionProofMode.None && proofNoneReason.trim().length < 3) {
      helper.error(strings.PROOF_NONE_REASON_REQUIRED)
      return
    }
    setBusy(true)
    try {
      const num = (value: string) => (value.trim() === '' ? null : Number(value))
      const payload: bookcarsTypes.UpdateAgencyReturnSettingsPayload = {
        includedKmPerDay: num(form.includedKmPerDay),
        extraKmPrice: num(form.extraKmPrice),
        fuelPricePerLitre: num(form.fuelPricePerLitre),
        washFee: num(form.washFee),
        defaultDeposit: num(form.defaultDeposit),
        lateFeePerHour: num(form.lateFeePerHour),
        lateFeePerDay: num(form.lateFeePerDay),
        oneWayFee: num(form.oneWayFee),
        deliveryFee: num(form.deliveryFee),
        collectionFee: num(form.collectionFee),
        noShowFeeAmount: num(form.noShowFeeAmount),
        turnaroundMinutes: num(form.turnaroundMinutes),
        inspectionProofMode: (proofMode || null) as bookcarsTypes.InspectionProofMode | null,
        inspectionProofNoneReason: proofMode === bookcarsTypes.InspectionProofMode.None ? proofNoneReason.trim() : null,
      }
      const res = await AgencyReturnSettingsService.updateAgencyReturnSettings(payload, supplierId)
      if (res.status === 200) {
        helper.info(strings.RETURN_SETTINGS_SAVED)
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setBusy(false)
    }
  }

  const field = (label: string, key: keyof typeof form) => (
    <TextField
      label={label}
      type="number"
      value={form[key]}
      onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      inputProps={{ min: 0 }}
    />
  )

  return (
    <Paper className="supplier-form-update" elevation={10} sx={{ mt: 2, p: 2 }}>
      <Typography variant="h6" component="h2">{strings.RETURN_SETTINGS}<HelpIcon text={helpStrings.HELP_RETURN_RATES} /></Typography>
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', marginTop: 8 }}>
        {field(strings.INCLUDED_KM_PER_DAY, 'includedKmPerDay')}
        {field(strings.EXTRA_KM_PRICE, 'extraKmPrice')}
        {field(strings.FUEL_PRICE_PER_LITRE, 'fuelPricePerLitre')}
        {field(strings.WASH_FEE, 'washFee')}
        {field(strings.DEFAULT_DEPOSIT, 'defaultDeposit')}
        {field(strings.LATE_FEE_PER_HOUR, 'lateFeePerHour')}
        {field(strings.LATE_FEE_PER_DAY, 'lateFeePerDay')}
        {field(strings.ONE_WAY_FEE, 'oneWayFee')}
        {field(deliveryStrings.DEFAULT_DELIVERY_FEE, 'deliveryFee')}
        {field(deliveryStrings.DEFAULT_COLLECTION_FEE, 'collectionFee')}
        {field(strings.NO_SHOW_FEE_AMOUNT, 'noShowFeeAmount')}
        {field(strings.TURNAROUND_MINUTES, 'turnaroundMinutes')}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
        <FormControl size="small" sx={{ minWidth: 280 }}>
          <InputLabel id="proof-mode-agency-label">{strings.PROOF_MODE_AGENCY}</InputLabel>
          <Select
            labelId="proof-mode-agency-label"
            label={strings.PROOF_MODE_AGENCY}
            value={proofMode}
            onChange={(e) => setProofMode(e.target.value)}
          >
            <MenuItem value="">{strings.PROOF_AGENCY_DEFAULT_OPTION}</MenuItem>
            <MenuItem value={bookcarsTypes.InspectionProofMode.PhotosAndVideo}>{strings.PROOF_PHOTOS_VIDEO}</MenuItem>
            <MenuItem value={bookcarsTypes.InspectionProofMode.VideoOnly}>{strings.PROOF_VIDEO_ONLY}</MenuItem>
            <MenuItem value={bookcarsTypes.InspectionProofMode.PhotosOnly}>{strings.PROOF_PHOTOS_ONLY}</MenuItem>
            <MenuItem value={bookcarsTypes.InspectionProofMode.None}>{strings.PROOF_NONE}</MenuItem>
          </Select>
        </FormControl>
        {proofMode === bookcarsTypes.InspectionProofMode.None && (
          <TextField
            size="small"
            label={strings.PROOF_NONE_REASON}
            value={proofNoneReason}
            onChange={(e) => setProofNoneReason(e.target.value)}
            sx={{ minWidth: 280 }}
          />
        )}
      </div>
      <Button sx={{ mt: 1 }} variant="contained" size="small" disabled={busy} onClick={save}>{commonStrings.SAVE}</Button>
      {form.includedKmPerDay === '' && form.extraKmPrice === '' && form.fuelPricePerLitre === '' && form.washFee === '' && form.defaultDeposit === '' && form.lateFeePerHour === '' && form.lateFeePerDay === '' && form.oneWayFee === '' && form.deliveryFee === '' && form.collectionFee === '' && form.noShowFeeAmount === '' && form.turnaroundMinutes === '' && (
        <Typography variant="body2" sx={{ mt: 1 }}>{strings.RETURN_RATES_NOT_SET}</Typography>
      )}
    </Paper>
  )
}

export default ReturnSettingsForm
