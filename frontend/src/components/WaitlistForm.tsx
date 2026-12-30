import React, { useState } from 'react'
import {
  Button,
  Card,
  CardContent,
  Checkbox,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  OutlinedInput,
  Typography,
} from '@mui/material'
import { strings } from '@/lang/waitlist'
import * as helper from '@/utils/helper'
import * as AvailabilityService from '@/services/AvailabilityService'

interface WaitlistFormProps {
  from?: Date
  to?: Date
  supplier?: string
  car?: string
  carType?: string
}

/**
 * R36 (gap-hunt #3) - notify-me opt-in for a sold-out search or
 * car. Consent checkbox is unchecked by default and required;
 * contact is email OR WhatsApp number. One notification only,
 * entries expire with the dates (backend).
 */
const WaitlistForm = ({ from, to, supplier, car, carType }: WaitlistFormProps) => {
  const [email, setEmail] = useState('')
  const [whatsapp, setWhatsapp] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  if (!from || !to || (!supplier && !car)) {
    return null
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!consent) {
      setError(strings.CONSENT_REQUIRED)
      return
    }
    const contactType = email.trim() ? 'email' : 'whatsapp'
    const contact = email.trim() || whatsapp.trim()
    if (!contact) {
      setError(strings.CONTACT_REQUIRED)
      return
    }
    setSubmitting(true)
    try {
      await AvailabilityService.createWaitlistEntry({
        supplier,
        car,
        carType,
        contactType,
        contact,
        from,
        to,
        consent,
      })
      setDone(true)
      helper.info(strings.SUCCESS)
    } catch (err) {
      helper.error(err)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card variant="outlined" className="waitlist-form">
      <CardContent>
        <Typography variant="h6">{car ? strings.TITLE_CAR : strings.TITLE}</Typography>
        <Typography color="textSecondary">{strings.DESC}</Typography>
        {done
          ? <Typography>{strings.SUCCESS}</Typography>
          : (
            <form onSubmit={onSubmit} noValidate>
              <FormControl fullWidth margin="dense">
                <InputLabel htmlFor="waitlist-email">{strings.EMAIL}</InputLabel>
                <OutlinedInput
                  id="waitlist-email"
                  type="email"
                  label={strings.EMAIL}
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </FormControl>
              <FormControl fullWidth margin="dense">
                <InputLabel htmlFor="waitlist-whatsapp">{strings.WHATSAPP}</InputLabel>
                <OutlinedInput
                  id="waitlist-whatsapp"
                  type="tel"
                  label={strings.WHATSAPP}
                  autoComplete="tel"
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(e.target.value)}
                />
              </FormControl>
              <FormControlLabel
                control={(
                  <Checkbox
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    color="primary"
                  />
                )}
                label={strings.CONSENT}
              />
              {error && <FormHelperText error>{error}</FormHelperText>}
              <Button
                type="submit"
                variant="contained"
                color="primary"
                disableElevation
                disabled={submitting}
                fullWidth
              >
                {strings.SUBMIT}
              </Button>
            </form>
          )}
      </CardContent>
    </Card>
  )
}

export default WaitlistForm
