import React, { useRef, useState } from 'react'
import {
  Paper,
  FormControl,
  InputLabel,
  Input,
  Button,
  FormHelperText,
} from '@mui/material'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'
import { strings as suStrings } from '@/lang/sign-up'
import { strings } from '@/lang/sign-in'
import { strings as csStrings } from '@/lang/checkout-status'
import * as UserService from '@/services/UserService'
import { parseCheckoutState, buildCheckoutSearch } from '@/utils/checkoutState'
import { useUserContext, UserContextType } from '@/context/UserContext'
import Error from '@/components/Error'
import Layout from '@/components/Layout'
import SocialLogin from '@/components/SocialLogin'
import Footer from '@/components/Footer'
import { schema, FormFields } from '@/models/SignInForm'
import PasswordInput from '@/components/PasswordInput'

import '@/assets/css/signin.css'

const SignIn = () => {
  const navigate = useNavigate()

  const { setUser, setUserLoaded } = useUserContext() as UserContextType
  const [visible, setVisible] = useState(false)

  const {
    register,
    setValue,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
    clearErrors,
  } = useForm({
    resolver: zodResolver(schema),
    mode: 'onSubmit',
  })

  const signinError = () => {
    setError('root', { message: strings.ERROR_IN_SIGN_IN })
  }

  const submittingRef = useRef(false)
  const onSubmit = async ({ email, password }: FormFields) => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      const data: bookcarsTypes.SignInPayload = {
        email,
        password,
        stayConnected: UserService.getStayConnected()
      }

      const res = await UserService.signin(data)

      if (res.status === 200) {
        if (res.data.blacklisted) {
          await UserService.signout(false)
          setError('root', { message: strings.IS_BLACKLISTED })
        } else {
          const user = await UserService.getUser(res.data._id)
          setUser(user)
          setUserLoaded(true)
        }
      } else {
        signinError()
      }
    } catch (err) {
      const e = err as { code?: string, response?: { status?: number, data?: { code?: string, message?: string } } }
      const status = e.response?.status
      const code = e.response?.data?.code || (typeof e.response?.data?.message === 'string' ? e.response.data.message.split(':')[0] : '')
      if (code === 'MUST_CHANGE_PASSWORD') setError('root', { message: strings.ERROR_MUST_CHANGE })
      else if (!e.response || e.code === 'OFFLINE_NO_NETWORK' || e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') setError('root', { message: strings.ERROR_OFFLINE })
      else if (status === 429 || status === 503 || (status !== undefined && status >= 500)) setError('root', { message: strings.ERROR_TRY_LATER })
      else signinError()
    } finally {
      submittingRef.current = false
    }
  }

  const onLoad = async (user?: bookcarsTypes.User) => {
    UserService.setStayConnected(false)

    if (user) {
      const params = new URLSearchParams(window.location.search)

      if (params.has('from')) {
        const from = params.get('from')
        if (from === 'checkout') {
          // R9-09 - carry the checkout selection in the URL (and refresh
          // the sessionStorage backup) so a refresh after sign-in restores
          // the booking instead of the dead-end page.
          const checkoutState = parseCheckoutState({
            carId: params.get('c'),
            pickupLocationId: params.get('p'),
            dropOffLocationId: params.get('d'),
            from: new Date(Number(params.get('f'))),
            to: new Date(Number(params.get('t'))),
          })
          if (checkoutState) {
            try {
              sessionStorage.setItem('bc-checkout-state', JSON.stringify({
                carId: checkoutState.carId,
                pickupLocationId: checkoutState.pickupLocationId,
                dropOffLocationId: checkoutState.dropOffLocationId,
                from: checkoutState.from.toISOString(),
                to: checkoutState.to.toISOString(),
              }))
            } catch {
              // Storage unavailable - the URL below still restores it.
            }
            navigate(`/checkout${buildCheckoutSearch(checkoutState)}`, {
              state: {
                carId: checkoutState.carId,
                pickupLocationId: checkoutState.pickupLocationId,
                dropOffLocationId: checkoutState.dropOffLocationId,
                from: checkoutState.from,
                to: checkoutState.to,
              }
            })
          } else {
            navigate('/checkout')
          }
        } else {
          navigate('/')
        }
      } else {
        navigate('/')
      }
    } else {
      setVisible(true)
    }
  }

  return (
    <Layout strict={false} onLoad={onLoad}>

      <div className="signin">
        <Paper className={`signin-form ${visible ? '' : 'hidden'}`} elevation={10}>
          <form onSubmit={handleSubmit(onSubmit)} noValidate>
            <h1 className="signin-form-title">{strings.SIGN_IN_HEADING}</h1>
            <FormControl fullWidth margin="dense" error={!!errors.email}>
              <InputLabel htmlFor="signin-email">{commonStrings.EMAIL}</InputLabel>
              <Input id="signin-email"
                type="email"
                {...register('email')}
                onChange={(e) => {
                  if (errors.email) {
                    clearErrors('email')
                  }
                  // Without the next line, if the field is auto-filled by the browser, react-form does not know it
                  setValue('email', e.target.value)
                }}
                autoComplete="email"
                required
              />
              <FormHelperText error={!!errors.email}>{errors.email?.message || ''}</FormHelperText>
            </FormControl>

            <PasswordInput
              label={commonStrings.PASSWORD}
              {...register('password')}
              error={!!errors.password}
              helperText={errors.password?.message}
              onChange={(e) => {
                if (errors.password) {
                  clearErrors('password')
                }
                setValue('password', e.target.value)
              }}
              required
              autoComplete="current-password"
            />

            <div className="stay-connected">
              <input
                id="stay-connected"
                type="checkbox"
                onChange={(e) => UserService.setStayConnected(e.currentTarget.checked)}
              />
              <label
                htmlFor="stay-connected"
              >
                {strings.STAY_CONNECTED}
              </label>
            </div>

            <div className="forgot-password-wrapper">
              <Button variant="text" onClick={() => navigate('/forgot-password')} className="btn-lnk">{strings.RESET_PASSWORD}</Button>
            </div>
            <div className="forgot-password-wrapper">
              <Button variant="text" onClick={() => navigate('/booking-lookup')} className="btn-lnk">{csStrings.FIND_BOOKING}</Button>
            </div>

            <SocialLogin />

            <div className="signin-buttons">
              <Button variant="outlined" color="primary" onClick={() => navigate('/sign-up')} className="btn-margin btn-margin-bottom">
                {suStrings.SIGN_UP}
              </Button>
              <Button type="submit" variant="contained" className="btn-primary btn-margin btn-margin-bottom" disabled={isSubmitting}>
                {strings.SIGN_IN}
              </Button>
            </div>
            <div className="form-error">
              {errors.root && <Error message={errors.root.message!} />}
            </div>
          </form>
        </Paper>
      </div>

      <Footer />

    </Layout>
  )
}

export default SignIn
