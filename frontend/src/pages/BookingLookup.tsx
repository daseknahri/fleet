import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Paper,
  FormControl,
  InputLabel,
  Input,
  FormHelperText,
} from '@mui/material'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as BookingService from '@/services/BookingService'
import Layout from '@/components/Layout'
import { strings } from '@/lang/booking-lookup'
import * as helper from '@/utils/helper'
import Footer from '@/components/Footer'
import Error from '@/components/Error'
import { schema, FormFields } from '@/models/BookingLookupForm'

import '@/assets/css/booking-lookup.css'

// R2-A15 - guest booking lookup by reference + email. On success the
// booking detail opens via the session capability token (?session=),
// the same token getBooking already accepts. A wrong reference OR a
// wrong email shows the same generic LOOKUP_NOT_FOUND (no oracle).
const BookingLookup = () => {
  const navigate = useNavigate()
  const [visible, setVisible] = useState(false)
  const [notFound, setNotFound] = useState(false)

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onSubmit',
  })

  const onLoad = () => {
    setVisible(true)
  }

  const onSubmit = async ({ reference, email }: FormFields) => {
    try {
      setNotFound(false)
      const result = await BookingService.lookupGuest(reference, email)
      const expires = result.guestAccessExpiresAt || result.expiresAt
      navigate(`/booking?b=${result.bookingId}&session=${encodeURIComponent(result.guestToken || result.sessionId)}${expires ? `&exp=${encodeURIComponent(expires)}` : ''}`)
    } catch (err) {
      if ((err as any)?.response?.status === 404) {
        setNotFound(true)
      } else {
        helper.error(err)
      }
    }
  }

  return (
    <Layout onLoad={onLoad}>
      {visible && (
        <div className="booking-lookup">
          <Paper className="form">
            <h1>{strings.TITLE}</h1>
            {/* R13-FE-11: no margin="dense" here - dense inputs measured
                32px tall, below the 44px bar; the padding in
                booking-lookup.css carries the height instead. */}
            <form onSubmit={handleSubmit(onSubmit)}>
              <FormControl fullWidth>
                <InputLabel>{strings.REFERENCE}</InputLabel>
                <Input {...register('reference')} autoComplete="off" />
                {errors.reference && <FormHelperText error>{errors.reference.message}</FormHelperText>}
              </FormControl>
              <FormControl fullWidth>
                <InputLabel>{strings.EMAIL}</InputLabel>
                <Input {...register('email')} type="email" autoComplete="email" />
                {errors.email && <FormHelperText error>{errors.email.message}</FormHelperText>}
              </FormControl>
              <div className="form-error">
                {notFound && <Error message={strings.LOOKUP_NOT_FOUND} />}
              </div>
              <Button type="submit" variant="contained" className="btn-primary" disabled={isSubmitting}>
                {strings.SUBMIT}
              </Button>
            </form>
          </Paper>
        </div>
      )}
      <Footer />
    </Layout>
  )
}

export default BookingLookup
