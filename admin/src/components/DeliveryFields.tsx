import React from 'react'
import { FormControlLabel, Switch, TextField, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/delivery'
import HelpIcon from '@/components/HelpIcon'
import { isPlausiblePhone, isMoneyValue } from '@/utils/formValidation'
import { strings as commonStrings } from '@/lang/common'

/**
 * Delivery-to-customer / collection-from-customer fields (22 Dec
 * 2026), shared by CreateBooking and UpdateBooking. Controlled:
 * the parent owns the two legs and sends them on the booking
 * payload; the server validates and folds the fees into the total.
 * Fee stays a string in the form so an untouched fee can mean
 * "agency default" on create — parents convert with legPayload().
 */
export interface DeliveryLegForm {
  requested: boolean
  address: string
  phone: string
  fee: string
}

export const emptyLeg = (): DeliveryLegForm => ({ requested: false, address: '', phone: '', fee: '' })

export const legFromBooking = (leg?: bookcarsTypes.BookingDelivery): DeliveryLegForm => (leg?.requested
  ? {
    requested: true,
    address: leg.address || '',
    phone: leg.phone || '',
    fee: leg.fee !== undefined && leg.fee !== null ? String(leg.fee) : '',
  }
  : emptyLeg())

/** Form leg -> API leg. Empty fee = omitted (agency default / stored fee). */
export const legPayload = (leg: DeliveryLegForm): bookcarsTypes.BookingDelivery => (leg.requested
  ? {
    requested: true,
    address: leg.address.trim(),
    phone: leg.phone.trim() || undefined,
    fee: leg.fee.trim() === '' ? undefined : Number(leg.fee),
  }
  : { requested: false })

/** Client-side guard mirroring the server rule; returns an error text or ''. */
export const legError = (leg: DeliveryLegForm): string => {
  if (!leg.requested) {
    return ''
  }
  if (leg.address.trim().length < 3) {
    return strings.ADDRESS_REQUIRED
  }
  if (leg.fee.trim() !== '' && !isMoneyValue(leg.fee, true)) {
    return strings.FEE_INVALID
  }
  // E2E-A: a typed delivery phone must be plausible, like every
  // other phone in the app.
  if (leg.phone.trim() !== '' && !isPlausiblePhone(leg.phone)) {
    return commonStrings.PHONE_NOT_VALID
  }
  return ''
}

interface Props {
  delivery: DeliveryLegForm
  collection: DeliveryLegForm
  onChange: (delivery: DeliveryLegForm, collection: DeliveryLegForm) => void
  /** Car already out: delivery leg is history, collection still editable. */
  deliveryLocked?: boolean
  collectionLocked?: boolean
  /** Compact pages render the title on the collapsible header. */
  hideTitle?: boolean
}

const DeliveryFields = ({ delivery, collection, onChange, deliveryLocked, collectionLocked, hideTitle }: Props) => {
  const legFields = (
    leg: DeliveryLegForm,
    setLeg: (next: DeliveryLegForm) => void,
    labels: { toggle: string, address: string, fee: string },
    locked?: boolean,
  ) => (
    <div style={{ marginTop: 8 }}>
      <FormControlLabel
        control={(
          <Switch
            checked={leg.requested}
            disabled={locked}
            onChange={(e) => setLeg({ ...leg, requested: e.target.checked })}
          />
        )}
        label={labels.toggle}
        sx={{ minHeight: 44 }}
      />
      {leg.requested && (
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', marginTop: 4 }}>
          <TextField
            label={labels.address}
            value={leg.address}
            disabled={locked}
            required
            onChange={(e) => setLeg({ ...leg, address: e.target.value })}
          />
          <TextField
            label={strings.PHONE}
            value={leg.phone}
            disabled={locked}
            onChange={(e) => setLeg({ ...leg, phone: e.target.value })}
          />
          <TextField
            label={labels.fee}
            type="number"
            value={leg.fee}
            disabled={locked}
            inputProps={{ min: 0 }}
            onChange={(e) => setLeg({ ...leg, fee: e.target.value })}
          />
        </div>
      )}
    </div>
  )

  return (
    <div style={{ marginTop: hideTitle ? 0 : 16 }}>
      {!hideTitle && (
        <Typography variant="h6" component="h2">
          {strings.TITLE}
          <HelpIcon text={strings.HELP} />
        </Typography>
      )}
      {(deliveryLocked || collectionLocked) && (
        <Typography variant="body2" color="text.secondary">{strings.LOCKED}</Typography>
      )}
      {legFields(delivery, (next) => onChange(next, collection), {
        toggle: strings.DELIVER, address: strings.DELIVERY_ADDRESS, fee: strings.DELIVERY_FEE,
      }, deliveryLocked)}
      {legFields(collection, (next) => onChange(delivery, next), {
        toggle: strings.COLLECT, address: strings.COLLECTION_ADDRESS, fee: strings.COLLECTION_FEE,
      }, collectionLocked)}
    </div>
  )
}

export default DeliveryFields
