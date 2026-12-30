import React, { useCallback, useEffect, useState } from 'react'
import {
  Alert, Button, Chip, CircularProgress, TextField, Typography,
} from '@mui/material'
import { strings } from '@/lang/two-factor'
import * as UserService from '@/services/UserService'
import * as helper from '@/utils/helper'

type Step = 'idle' | 'password' | 'scan' | 'recovery' | 'disable'

const LOCALES: Record<string, string> = {
  fr: 'fr-FR', en: 'en-GB', ar: 'ar-MA', es: 'es-ES',
}

const formatDate = (value?: string | null): string => {
  if (!value) {
    return ''
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const locale = LOCALES[UserService.getLanguage()] || 'en-GB'
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date)
}

/**
 * R35 (gap-hunt #1) - optional TOTP enrolment on the security
 * (change-password) page, own account only. Enable/disable revoke
 * every session server-side, so both end by signing this device
 * out and returning to sign-in, where the new state is proved.
 */
const TwoFactorSettings = () => {
  const [status, setStatus] = useState<UserService.TwoFactorStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [step, setStep] = useState<Step>('idle')
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [setupData, setSetupData] = useState<UserService.TwoFactorSetup | null>(null)
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      setStatus(await UserService.getTwoFactorStatus())
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const reset = () => {
    setStep('idle')
    setPassword('')
    setCode('')
    setSetupData(null)
  }

  const startSetup = async () => {
    setBusy(true)
    try {
      setSetupData(await UserService.setupTwoFactor(password))
      setPassword('')
      setStep('scan')
    } catch (err) {
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      helper.error(null, httpStatus === 403 ? strings.ERROR_PASSWORD : strings.ERROR_GENERIC)
    } finally {
      setBusy(false)
    }
  }

  const verifyEnable = async () => {
    setBusy(true)
    try {
      const result = await UserService.enableTwoFactor(code.trim())
      setRecoveryCodes(result.recoveryCodes)
      setCode('')
      setSetupData(null)
      setStep('recovery')
    } catch (err) {
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      helper.error(null, httpStatus === 403 ? strings.ERROR_CODE : strings.ERROR_GENERIC)
    } finally {
      setBusy(false)
    }
  }

  const confirmDisable = async () => {
    setBusy(true)
    try {
      await UserService.disableTwoFactor(password, code.trim())
      helper.info(strings.SESSIONS_REVOKED)
      await UserService.signout()
    } catch (err) {
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      helper.error(null, httpStatus === 403 ? strings.ERROR_CODE : strings.ERROR_GENERIC)
      setBusy(false)
    }
  }

  const finishRecovery = async () => {
    helper.info(strings.SESSIONS_REVOKED)
    await UserService.signout()
  }

  if (loading) {
    return (
      <div>
        <Typography variant="h6">{strings.TITLE}</Typography>
        <CircularProgress size={28} sx={{ mt: 2 }} />
      </div>
    )
  }
  if (loadError || !status) {
    return (
      <div>
        <Typography variant="h6">{strings.TITLE}</Typography>
        <Alert severity="error" sx={{ mt: 2 }}>{strings.LOAD_ERROR}</Alert>
      </div>
    )
  }

  return (
    <div>
      <Typography variant="h6">
        {strings.TITLE}
        {' '}
        <Chip
          size="small"
          color={status.enabled ? 'success' : 'default'}
          label={status.enabled ? strings.ENABLED : strings.DISABLED}
        />
      </Typography>
      <Typography variant="body2" color="text.secondary">{strings.SUBTITLE}</Typography>

      {status.enabled && step === 'idle' && (
        <div>
          <Typography variant="body2" sx={{ mt: 1 }}>
            {`${strings.ENABLED_SINCE}: ${formatDate(status.enabledAt)}`}
            {' · '}
            {`${strings.RECOVERY_LEFT}: ${status.recoveryCodesRemaining}`}
          </Typography>
          <Button
            size="small"
            color="error"
            sx={{ mt: 2 }}
            onClick={() => setStep('disable')}
          >
            {strings.DISABLE}
          </Button>
        </div>
      )}

      {!status.enabled && step === 'idle' && (
        <Button
          size="small"
          variant="contained"
          className="btn-primary"
          sx={{ mt: 2 }}
          onClick={() => setStep('password')}
        >
          {strings.START}
        </Button>
      )}

      {step === 'password' && (
        <div>
          <Typography variant="body2" sx={{ mt: 2 }}>{strings.PASSWORD_HINT}</Typography>
          <TextField
            fullWidth
            margin="dense"
            type="password"
            label={strings.PASSWORD}
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
          />
          <Button size="small" disabled={busy || !password} onClick={() => void startSetup()}>
            {strings.START}
          </Button>
          <Button size="small" disabled={busy} onClick={reset}>
            {strings.CANCEL}
          </Button>
        </div>
      )}

      {step === 'scan' && setupData && (
        <div>
          <Typography variant="body2" sx={{ mt: 2 }}>{strings.SCAN}</Typography>
          <img
            src={setupData.qrCodeDataUrl}
            alt={strings.TITLE}
            width={200}
            height={200}
            style={{ display: 'block', margin: '12px auto', background: '#fff', padding: 8 }}
          />
          <Typography variant="body2" color="text.secondary">
            {`${strings.MANUAL_KEY} ${setupData.secret}`}
          </Typography>
          <TextField
            fullWidth
            margin="dense"
            label={strings.CODE}
            value={code}
            autoComplete="one-time-code"
            inputProps={{ inputMode: 'numeric', maxLength: 12 }}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button
            size="small"
            variant="contained"
            className="btn-primary"
            disabled={busy || code.trim().length < 6}
            onClick={() => void verifyEnable()}
          >
            {strings.VERIFY_ENABLE}
          </Button>
          <Button size="small" disabled={busy} onClick={reset}>
            {strings.CANCEL}
          </Button>
        </div>
      )}

      {step === 'recovery' && (
        <div>
          <Typography variant="subtitle1" sx={{ mt: 2 }}>{strings.RECOVERY_TITLE}</Typography>
          <Alert severity="warning" sx={{ mt: 1, mb: 2 }}>{strings.RECOVERY_HINT}</Alert>
          <Typography
            component="pre"
            variant="body2"
            sx={{ fontFamily: 'monospace', lineHeight: 1.9, textAlign: 'center' }}
          >
            {recoveryCodes.join('\n')}
          </Typography>
          <Button
            size="small"
            variant="contained"
            className="btn-primary"
            sx={{ mt: 2 }}
            onClick={() => void finishRecovery()}
          >
            {strings.RECOVERY_DONE}
          </Button>
        </div>
      )}

      {step === 'disable' && (
        <div>
          <Alert severity="warning" sx={{ mt: 2 }}>{strings.DISABLE_HINT}</Alert>
          <TextField
            fullWidth
            margin="dense"
            type="password"
            label={strings.PASSWORD}
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
          />
          <TextField
            fullWidth
            margin="dense"
            label={strings.CODE}
            value={code}
            autoComplete="one-time-code"
            inputProps={{ inputMode: 'numeric', maxLength: 12 }}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button
            size="small"
            color="error"
            variant="contained"
            disabled={busy || !password || code.trim().length < 6}
            onClick={() => void confirmDisable()}
          >
            {strings.CONFIRM_DISABLE}
          </Button>
          <Button size="small" disabled={busy} onClick={reset}>
            {strings.CANCEL}
          </Button>
        </div>
      )}
    </div>
  )
}

export default TwoFactorSettings
