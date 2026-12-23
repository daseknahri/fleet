import React, { useEffect, useRef, useState } from 'react'
import {
  OutlinedInput,
  InputLabel,
  FormControl,
  FormHelperText,
  Button,
  Paper,
  Checkbox,
  Link
} from '@mui/material'
import { useNavigate, useLocation } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/sign-up'
import { strings as signinStrings } from '@/lang/sign-in'
import * as UserService from '@/services/UserService'
import { useRecaptchaContext, RecaptchaContextType } from '@/context/RecaptchaContext'
import Layout from '@/components/Layout'
import Error from '@/components/Error'
import Backdrop from '@/components/SimpleBackdrop'
import DatePicker from '@/components/DatePicker'
import SocialLogin from '@/components/SocialLogin'
import Footer from '@/components/Footer'
import { schema, FormFields } from '@/models/SignUpForm'
import PasswordInput from '@/components/PasswordInput'

import '@/assets/css/signup.css'

const SignUp = () => {
  const navigate = useNavigate()
  const location = useLocation()

  const { reCaptchaLoaded, generateReCaptchaToken } = useRecaptchaContext() as RecaptchaContextType

  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)
  const [recaptchaError, setRecaptchaError] = useState(false)
  const [visible, setVisible] = useState(false)
  const [success, setSuccess] = useState(false)

  const { register, handleSubmit, formState: { errors, isSubmitting }, setError, clearErrors, setValue, reset } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onSubmit'
  })

  // Reset form and view state whenever search params or route changes
  useEffect(() => {
    if (UserService.getCurrentUser()) {
      navigate('/')
    } else {
      setLanguage(UserService.getLanguage())
      setSuccess(false)
      setRecaptchaError(false)
      setVisible(true)
      reset()
    }
  }, [location.search, location.pathname, navigate, reset])

  useEffect(() => {
    if (success) {
      window.scrollTo(0, 0)
    }
  }, [success])

  const submittingRef = useRef(false)
  const onSubmit = async (data: FormFields) => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      let recaptchaToken = ''
      if (reCaptchaLoaded) {
        recaptchaToken = await generateReCaptchaToken()
        if (!(await helper.verifyReCaptcha(recaptchaToken))) {
          recaptchaToken = ''
        }
      }

      if (env.RECAPTCHA_ENABLED && !recaptchaToken) {
        setRecaptchaError(true)
        return
      }

      const payload: bookcarsTypes.SignUpPayload = {
        email: data.email,
        phone: data.phone,
        password: data.password,
        fullName: data.fullName,
        birthDate: data.birthDate,
        language: UserService.getLanguage()
      }

      const status = await UserService.signup(payload)

      if (status === 200) {
        setVisible(false)
        setSuccess(true)
      } else {
        setError('root', { message: strings.SIGN_UP_ERROR })
      }
    } catch (err) {
      const e = err as { code?: string, response?: { status?: number } }
      const status = e.response?.status
      if (!e.response || e.code === 'OFFLINE_NO_NETWORK' || e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') setError('root', { message: strings.SIGN_UP_OFFLINE })
      else if (status === 429 || status === 503 || (status !== undefined && status >= 500)) setError('root', { message: strings.SIGN_UP_TRY_LATER })
      else setError('root', { message: strings.SIGN_UP_ERROR })
    } finally {
      submittingRef.current = false
    }
  }

  const onLoad = (user?: bookcarsTypes.User) => {
    if (user) {
      navigate('/')
    } else {
      setLanguage(UserService.getLanguage())
      setVisible(true)
    }
  }

  return (
    <Layout strict={false} onLoad={onLoad}>
      <div className="signup">
        {visible && !success && (
          <Paper className="signup-form" elevation={10}>
            <h1 className="signup-form-title">{strings.SIGN_UP_HEADING}</h1>
            <form onSubmit={handleSubmit(onSubmit)} noValidate>
              <div>
                <FormControl fullWidth margin="dense" error={!!errors.fullName}>
                  <InputLabel className="required" htmlFor="signup-fullName">{commonStrings.FULL_NAME}</InputLabel>
                  <OutlinedInput id="signup-fullName"
                    type="text"
                    {...register('fullName')}
                    label={commonStrings.FULL_NAME}
                    autoComplete="name"
                    required
                  />
                  <FormHelperText error={!!errors.fullName}>{errors.fullName?.message || ''}</FormHelperText>
                </FormControl>
                <FormControl fullWidth margin="dense" error={!!errors.email}>
                  <InputLabel className="required" htmlFor="signup-email">{commonStrings.EMAIL}</InputLabel>
                  <OutlinedInput id="signup-email"
                    type="email"
                    {...register('email')}
                    label={commonStrings.EMAIL}
                    autoComplete="email"
                    onChange={() => {
                      if (errors.email) {
                        clearErrors('email')
                      }
                    }}
                    required
                  />
                  <FormHelperText error={!!errors.email}>{errors.email?.message || ''}</FormHelperText>
                </FormControl>
                <FormControl fullWidth margin="dense" error={!!errors.phone}>
                  <InputLabel className="required" htmlFor="signup-phone">{commonStrings.PHONE}</InputLabel>
                  <OutlinedInput id="signup-phone"
                    type="tel"
                    {...register('phone')}
                    label={commonStrings.PHONE}
                    autoComplete="tel"
                    onChange={() => {
                      if (errors.phone) {
                        clearErrors('phone')
                      }
                    }}
                    required
                  />
                  <FormHelperText error={!!errors.phone}>{errors.phone?.message || ''}</FormHelperText>
                </FormControl>
                <FormControl fullWidth margin="dense" error={!!errors.birthDate}>
                  <DatePicker
                    label={commonStrings.BIRTH_DATE}
                    variant="outlined"
                    required
                    onChange={(birthDate) => {
                      if (birthDate) {
                        if (errors.birthDate) {
                          clearErrors('birthDate')
                        }
                        setValue('birthDate', birthDate, { shouldValidate: true })
                      }
                    }}
                    language={language}
                  />
                  <FormHelperText error={!!errors.birthDate}>{errors.birthDate?.message || ''}</FormHelperText>
                </FormControl>

                <PasswordInput
                  label={commonStrings.PASSWORD}
                  variant="outlined"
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
                  inputProps={{
                    autoComplete: 'new-password',
                    form: {
                      autoComplete: 'off',
                    },
                  }}
                />

                <PasswordInput
                  label={commonStrings.CONFIRM_PASSWORD}
                  variant="outlined"
                  {...register('confirmPassword')}
                  error={!!errors.confirmPassword}
                  helperText={errors.confirmPassword?.message}
                  onChange={(e) => {
                    if (errors.confirmPassword) {
                      clearErrors('confirmPassword')
                    }
                    setValue('confirmPassword', e.target.value)
                  }}
                  required
                  inputProps={{
                    autoComplete: 'new-password',
                    form: {
                      autoComplete: 'off',
                    },
                  }}
                />

                <div className="signup-tos">
                  <div className="signup-tos-row">
                    <Checkbox
                      {...register('tos')}
                      color="primary"
                      inputProps={{ 'aria-label': commonStrings.TOS }}
                      onChange={() => {
                        if (errors.tos) {
                          clearErrors('tos')
                        }
                      }}
                    />
                    <Link href="/tos" target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} sx={{ display: 'block' }}>
                      {commonStrings.TOS}
                    </Link>
                  </div>
                  <FormHelperText error={!!errors.tos}>{errors.tos?.message || ''}</FormHelperText>
                </div>

                <SocialLogin redirectToHomepage />

                <div className="buttons">
                  <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" disabled={isSubmitting}>
                    {strings.SIGN_UP}
                  </Button>
                  <Button variant="outlined" color="primary" className="btn-margin-bottom" onClick={() => navigate('/')}>
                    {commonStrings.CANCEL}
                  </Button>
                </div>
              </div>
              <div className="form-error">
                {errors.root && <Error message={errors.root.message!} />}
                {recaptchaError && <Error message={commonStrings.RECAPTCHA_ERROR} />}
              </div>
            </form>
          </Paper>
        )}

        {success && (
          <Paper className="signup-form" elevation={10}>
            <h1>{strings.SIGN_UP_SUCCESS_HEADING}</h1>
            <p>{strings.SIGN_UP_SUCCESS_MESSAGE}</p>
            <div className="buttons" style={{ marginTop: 20 }}>
              <Button variant="contained" className="btn-primary" onClick={() => navigate('/sign-in')}>
                {signinStrings.SIGN_IN}
              </Button>
            </div>
          </Paper>
        )}
      </div>

      <Footer />

      {isSubmitting && <Backdrop text={commonStrings.PLEASE_WAIT} />}
    </Layout>
  )
}

export default SignUp
