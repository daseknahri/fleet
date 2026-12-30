import React, { useRef, useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Paper,
  FormControl,
  InputLabel,
  Input,
  Button,
  FormHelperText,
} from '@mui/material'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/sign-in'
import { strings as twoFactorStrings } from '@/lang/two-factor'
import * as UserService from '@/services/UserService'
import Header from '@/components/Header'
import Error from '@/components/Error'
import * as langHelper from '@/utils/langHelper'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { schema, FormFields } from '@/models/SignInForm'
import PasswordInput from '@/components/PasswordInput'

import '@/assets/css/signin.css'

const SignIn = () => {
  const navigate = useNavigate()

  const { setUser, setUserLoaded } = useUserContext() as UserContextType
  const [visible, setVisible] = useState(false)
  // R35 (gap-hunt #1): second step for an enrolled account.
  const [challengeToken, setChallengeToken] = useState<string | null>(null)
  const [challengeCode, setChallengeCode] = useState('')
  const [challengeBusy, setChallengeBusy] = useState(false)
  const [stayConnectedValue, setStayConnectedValue] = useState(false)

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
    defaultValues: {
      stayConnected: false,
    },
  })

  const signinError = () => {
    setError('root', { message: strings.ERROR_IN_SIGN_IN })
  }


  const finishSignIn = async (signedUser: bookcarsTypes.User) => {
    if (signedUser.blacklisted) {
      await UserService.signout(false)
      setError('root', { message: strings.IS_BLACKLISTED })
      return
    }
    const user = await UserService.getUser(signedUser._id)
    setUser(user)
    setUserLoaded(true)
    const params = new URLSearchParams(window.location.search)
    if (params.has('u')) {
      navigate(`/user${window.location.search}`)
    } else if (params.has('c')) {
      navigate(`/supplier${window.location.search}`)
    } else if (params.has('cr')) {
      navigate(`/car${window.location.search}`)
    } else if (params.has('b')) {
      navigate(`/update-booking${window.location.search}`)
    } else {
      navigate('/')
    }
  }

  const onChallengeSubmit = async () => {
    if (!challengeToken || challengeBusy) {
      return
    }
    setChallengeBusy(true)
    try {
      const res = await UserService.twoFactorChallenge(
        challengeToken,
        challengeCode.trim(),
        stayConnectedValue,
      )
      if (res.status === 200 && res.data?._id) {
        await finishSignIn(res.data)
      } else {
        setError('root', { message: twoFactorStrings.CHALLENGE_ERROR })
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      setError('root', {
        message: status === 429
          ? twoFactorStrings.CHALLENGE_LOCKED
          : twoFactorStrings.CHALLENGE_ERROR,
      })
    } finally {
      setChallengeBusy(false)
    }
  }

  const submittingRef = useRef(false)
  const onSubmit = async ({ email, password, stayConnected }: FormFields) => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      const data: bookcarsTypes.SignInPayload = {
        email,
        password,
        stayConnected: stayConnected,
      }

      const res = await UserService.signin(data)

      if (res.status === 200 && UserService.isTwoFactorChallenge(res.data)) {
        setStayConnectedValue(!!stayConnected)
        setChallengeToken(res.data.challengeToken)
        clearErrors('root')
      } else if (res.status === 200) {
        await finishSignIn(res.data as bookcarsTypes.User)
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

  useEffect(() => {
    const init = async () => {
      try {
        langHelper.setLanguage(strings)

        const currentUser = UserService.getCurrentUser()

        if (currentUser) {
          const status = await UserService.validateAccessToken()

          if (status === 200) {
            const user = await UserService.getUser(currentUser._id)

            if (user) {
              navigate(`/${window.location.search}`)
            } else {
              await UserService.signout()
            }
          }
        } else {
          setVisible(true)
        }
      } catch {
        await UserService.signout()
      }
    }

    init()
  }, [navigate])

  return (
    <div>
      <Header />

      {visible && (
        <div className="signin">
          <Paper className={`signin-form ${visible ? '' : 'hidden'}`} elevation={10}>
            <form onSubmit={handleSubmit(onSubmit)}>
              <h1 className="signin-form-title">{strings.SIGN_IN_HEADING}</h1>
              <FormControl fullWidth margin="dense" error={!!errors.email}>
                <InputLabel htmlFor="email">{commonStrings.EMAIL}</InputLabel>
                <Input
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
                autoComplete="password"
              />

              <div className="stay-connected">
                <input
                  id="stay-connected"
                  type="checkbox"
                  onChange={(e) => {
                    setValue('stayConnected', e.currentTarget.checked)
                  }}
                />
                <label
                  htmlFor="stay-connected"
                >
                  {strings.STAY_CONNECTED}
                </label>
              </div>

              <div className="forgot-password">
                <Button variant="text" onClick={() => navigate('/forgot-password')} className="btn-lnk">{strings.RESET_PASSWORD}</Button>
              </div>

              {challengeToken ? (
                <div>
                  <h2>{twoFactorStrings.CHALLENGE_TITLE}</h2>
                  <p>{twoFactorStrings.CHALLENGE_HINT}</p>
                  <FormControl fullWidth margin="dense">
                    <InputLabel htmlFor="two-factor-code">{twoFactorStrings.CODE}</InputLabel>
                    <Input
                      id="two-factor-code"
                      value={challengeCode}
                      autoComplete="one-time-code"
                      autoFocus
                      onChange={(e) => setChallengeCode(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void onChallengeSubmit()
                        }
                      }}
                    />
                  </FormControl>
                  <div className="signin-buttons">
                    <Button
                      type="button"
                      variant="contained"
                      size="small"
                      className="btn-primary"
                      disabled={challengeBusy || challengeCode.trim().length < 6}
                      onClick={() => void onChallengeSubmit()}
                    >
                      {twoFactorStrings.CHALLENGE_SUBMIT}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="signin-buttons">
                  <Button type="submit" variant="contained" size="small" className="btn-primary" disabled={isSubmitting}>
                    {strings.SIGN_IN}
                  </Button>
                </div>
              )}
              <div className="form-error">
                {errors.root && <Error message={errors.root.message!} />}
              </div>
            </form>
          </Paper>
        </div>
      )}
    </div>
  )
}

export default SignIn
