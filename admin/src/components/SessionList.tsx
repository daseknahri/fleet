import React, { useCallback, useEffect, useState } from 'react'
import {
  Alert, Button, Chip, CircularProgress, List, ListItem, ListItemText, Typography,
} from '@mui/material'
import { strings } from '@/lang/sessions'
import * as UserService from '@/services/UserService'
import * as helper from '@/utils/helper'

interface SessionListProps {
  userId: string
  // Own account: revoke-others keeps this device signed in.
  // Staff target (Owner/Manager): revoke-others signs out every device.
  self?: boolean
}

const LOCALES: Record<string, string> = {
  fr: 'fr-FR', en: 'en-GB', ar: 'ar-MA', es: 'es-ES',
}

const formatDate = (value?: string | null): string => {
  if (!value) {
    return strings.NEVER
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return strings.NEVER
  }
  const locale = LOCALES[UserService.getLanguage()] || 'en-GB'
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/**
 * R34 (gap-hunt #5) - minimal active-session list with revoke-one
 * and revoke-all-others. Used on the change-password (security)
 * page for the signed-in account and in the Team dialog for staff.
 */
const SessionList = ({ userId, self = false }: SessionListProps) => {
  const [data, setData] = useState<UserService.UserSessionsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmSid, setConfirmSid] = useState<string | null>(null)
  const [confirmOthers, setConfirmOthers] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      setData(await UserService.getSessions(userId))
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    void load()
  }, [load])

  const revokeOne = async (sid: string) => {
    setBusy(true)
    try {
      await UserService.revokeSession(userId, sid)
      helper.info(strings.REVOKED)
      setConfirmSid(null)
      await load()
    } catch (err) {
      helper.error(err, strings.REVOKE_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const revokeOthers = async () => {
    setBusy(true)
    try {
      await UserService.revokeOtherSessions(userId)
      helper.info(strings.REVOKED)
      setConfirmOthers(false)
      await load()
    } catch (err) {
      helper.error(err, strings.REVOKE_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const sessions = data?.sessions ?? []
  const othersCount = self
    ? sessions.filter((session) => !session.current).length
    : sessions.length

  return (
    <div>
      <Typography variant="h6">{strings.TITLE}</Typography>
      <Typography variant="body2" color="text.secondary">{strings.SUBTITLE}</Typography>
      <Typography variant="body2" sx={{ mt: 1 }}>
        {`${strings.LAST_LOGIN}: ${formatDate(data?.lastLoginAt)}`}
      </Typography>

      {loading && <CircularProgress size={28} sx={{ mt: 2 }} />}
      {!loading && loadError && <Alert severity="error" sx={{ mt: 2 }}>{strings.LOAD_ERROR}</Alert>}
      {!loading && !loadError && sessions.length === 0 && (
        <Typography variant="body2" sx={{ mt: 2 }}>{strings.EMPTY}</Typography>
      )}

      {!loading && !loadError && sessions.length > 0 && (
        <List dense>
          {sessions.map((session) => (
            <ListItem
              key={session.sid}
              secondaryAction={confirmSid === session.sid ? (
                <>
                  <Button size="small" color="error" disabled={busy} onClick={() => void revokeOne(session.sid)}>
                    {strings.CONFIRM}
                  </Button>
                  <Button size="small" disabled={busy} onClick={() => setConfirmSid(null)}>
                    {strings.CANCEL}
                  </Button>
                </>
              ) : (
                <Button
                  size="small"
                  color="error"
                  disabled={busy}
                  onClick={() => setConfirmSid(session.sid)}
                >
                  {strings.REVOKE}
                </Button>
              )}
            >
              <ListItemText
                primary={(
                  <>
                    {session.deviceLabel === 'Unknown device' ? strings.UNKNOWN_DEVICE : session.deviceLabel}
                    {session.current && (
                      <Chip label={strings.CURRENT_DEVICE} size="small" sx={{ ml: 1 }} />
                    )}
                  </>
                )}
                secondary={[
                  `${strings.SIGNED_IN}: ${formatDate(session.createdAt)}`,
                  `${strings.LAST_SEEN}: ${formatDate(session.lastSeenAt)}`,
                  ...(session.ip ? [`${strings.IP_ADDRESS}: ${session.ip}`] : []),
                  ...(confirmSid === session.sid ? [strings.CONFIRM_REVOKE] : []),
                ].join(' · ')}
              />
            </ListItem>
          ))}
        </List>
      )}

      {!loading && !loadError && othersCount > 0 && (
        confirmOthers ? (
          <div>
            <Typography variant="body2" sx={{ mb: 1 }}>
              {self ? strings.CONFIRM_REVOKE_OTHERS : strings.CONFIRM_REVOKE_ALL}
            </Typography>
            <Button size="small" color="error" variant="contained" disabled={busy} onClick={() => void revokeOthers()}>
              {strings.CONFIRM}
            </Button>
            <Button size="small" disabled={busy} onClick={() => setConfirmOthers(false)}>
              {strings.CANCEL}
            </Button>
          </div>
        ) : (
          <Button size="small" color="error" disabled={busy} onClick={() => setConfirmOthers(true)}>
            {self ? strings.REVOKE_OTHERS : strings.REVOKE_ALL}
          </Button>
        )
      )}
    </div>
  )
}

export default SessionList
