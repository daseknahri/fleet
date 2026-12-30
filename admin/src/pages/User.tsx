import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Typography,
  IconButton,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Tooltip,
  TextField,
  Link,
} from '@mui/material'
import { Delete as DeleteIcon } from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as ulStrings } from '@/lang/user-list'
import { strings as trashStrings } from '@/lang/trash'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import * as UserService from '@/services/UserService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as helper from '@/utils/helper'
import Layout from '@/components/Layout'
import Backdrop from '@/components/SimpleBackdrop'
import Avatar from '@/components/Avatar'
import BookingList from '@/components/BookingList'
import ClientDocuments, { clientStatusLabel, clientTypeLabel } from '@/components/ClientDocuments'
import Error from './Error'
import NoMatch from './NoMatch'
import * as SupplierService from '@/services/SupplierService'

import '@/assets/css/user.css'

const User = () => {
  const navigate = useNavigate()

  const statuses = helper.expandBookingStatuses(helper.getBookingStatuses().map((status) => status.value))

  const [loggedUser, setLoggedUser] = useState<bookcarsTypes.User>()
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [noMatch, setNoMatch] = useState(false)
  const [openDeleteDialog, setOpenDeleteDialog] = useState(false)
  const [trashReason, setTrashReason] = useState('')
  const [trashReasonTouched, setTrashReasonTouched] = useState(false)
  const [trashWarning, setTrashWarning] = useState<bookcarsTypes.TrashWarning | null>(null)
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [balance, setBalance] = useState<bookcarsTypes.ClientBalance>()
  const [oldestDue, setOldestDue] = useState<Date | undefined>(undefined)
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    if (visible) {
      const col1 = document.querySelector('.col-1')
      if (col1) {
        setOffset(col1.clientHeight)
      }
    }
  }, [visible])

  const onBeforeUpload = () => {
    setLoading(true)
  }

  const onAvatarChange = () => {
    setLoading(false)
  }

  // GA-PAR-22 FIX22 (F1): the detail-page Delete button trashes a
  // client (reason required) instead of hard-deleting it through the
  // legacy array path. Staff/supplier rows keep the legacy delete.
  const isClient = user?.type === bookcarsTypes.UserType.User
  const trashReasonValid = trashReason.trim().length >= 3 && trashReason.trim().length <= 1000

  const handleDelete = async () => {
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
    setOpenDeleteDialog(true)
    if (isClient && user?._id) {
      try {
        setTrashWarning(await UserService.getUserTrashWarning(user._id as string))
      } catch (err) {
        // advisory only
      }
    }
  }

  const handleConfirmDelete = async () => {
    try {
      if (user) {
        if (isClient) {
          if (!trashReasonValid) {
            setTrashReasonTouched(true)
            return
          }
          setOpenDeleteDialog(false)
          const status = await UserService.trashUsers([user._id as string], trashReason.trim())
          if (status === 200) {
            navigate('/clients')
          } else {
            helper.error()
            setLoading(false)
          }
          setTrashReason('')
          setTrashReasonTouched(false)
          setTrashWarning(null)
          return
        }
        setOpenDeleteDialog(false)

        const status = await UserService.deleteUsers([user._id as string])

        if (status === 200) {
          navigate('/users')
        } else {
          helper.error()
          setLoading(false)
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const handleCancelDelete = () => {
    setOpenDeleteDialog(false)
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
  }

  const onLoad = async (_loggedUser?: bookcarsTypes.User) => {
    if (_loggedUser && _loggedUser.verified) {
      setLoading(true)

      const params = new URLSearchParams(window.location.search)
      if (params.has('u')) {
        const id = params.get('u')
        if (id && id !== '') {
          try {
            const _user = await UserService.getUser(id)

            if (_user) {
              const setState = (_suppliers: string[]) => {
                setSuppliers(_suppliers)
                setLoggedUser(_loggedUser)
                setUser(_user)
                setVisible(true)
                setLoading(false)
              }

              if (_user.type === bookcarsTypes.UserType.User) {
                UserService.getClientBalance(_user._id as string).then(setBalance).catch(() => setBalance(undefined))
                // R2-B05 — oldest due date: the earliest PAYMENT due
                // date among this client's outstanding receivables.
                // paymentDueAt is the hold deadline / pickup day (the
                // date the money is actually due); dueAt is the rental
                // end and is only the fallback. The endpoint filters by
                // clientId server-side — no full-list fetch.
                RentalPaymentService.overdue({ clientId: _user._id }).then((res) => {
                  const dates = ((res?.rows || []) as unknown as Array<{ paymentDueAt?: string | Date, dueAt?: string | Date }>)
                    .map((row) => row.paymentDueAt || row.dueAt)
                    .filter((d): d is string | Date => !!d)
                    .map((d) => new Date(d).getTime())
                    .filter((t) => !Number.isNaN(t))
                  setOldestDue(dates.length > 0 ? new Date(Math.min(...dates)) : undefined)
                }).catch(() => setOldestDue(undefined))
              }

              const admin = helper.admin(_loggedUser)
              if (admin) {
                const _suppliers = await SupplierService.getAllSuppliers()
                const supplierIds = bookcarsHelper.flattenSuppliers(_suppliers)
                setState(supplierIds)
              } else {
                setState([_loggedUser._id as string])
              }
            } else {
              setLoading(false)
              setNoMatch(true)
            }
          } catch (err) {
            helper.error(err)
            setLoading(false)
            setError(true)
            setVisible(false)
          }
        } else {
          setLoading(false)
          setNoMatch(true)
        }
      } else {
        setLoading(false)
        setNoMatch(true)
      }
    }
  }

  const edit = loggedUser && user && (loggedUser.type === bookcarsTypes.RecordType.Admin || loggedUser._id === user._id || (loggedUser.type === bookcarsTypes.RecordType.Supplier && loggedUser._id === user.supplier))
  const supplier = user && user.type === bookcarsTypes.RecordType.Supplier

  let _suppliers: string[] = []
  if (loggedUser && user) {
    if ((supplier && loggedUser._id === user._id)
      || (loggedUser.type === bookcarsTypes.RecordType.Admin && user.type === bookcarsTypes.RecordType.Supplier)
    ) {
      _suppliers = [user._id as string]
    } else if (loggedUser.type === bookcarsTypes.RecordType.Supplier && user.type === bookcarsTypes.RecordType.User) {
      _suppliers = [loggedUser._id as string]
    } else if (loggedUser.type === bookcarsTypes.RecordType.Admin) {
      _suppliers = suppliers
    }
  }

  return (
    <Layout onLoad={onLoad} strict>
      {loggedUser && user && visible && (
        <div className="user">
          <div className="col-1">
            <section className="user-avatar-sec">
              <Avatar
                record={user}
                type={user.type}
                mode="update"
                size="large"
                hideDelete
                onBeforeUpload={onBeforeUpload}
                onChange={onAvatarChange}
                color="disabled"
                className={supplier ? 'supplier-avatar' : 'user-avatar'}
                readonly
                verified
              />
            </section>
            <Typography variant="h4" className="user-name">
              {user.fullName}
            </Typography>
            {user.type === bookcarsTypes.UserType.User && (
              <span className={`client-status-chip us-client-status-${(user.blacklisted || user.clientStatus === bookcarsTypes.ClientStatus.Blocked) ? 'blocked' : (user.clientStatus || bookcarsTypes.ClientStatus.Active).toLowerCase()}`}>
                {clientStatusLabel(user.blacklisted ? bookcarsTypes.ClientStatus.Blocked : user.clientStatus)}
              </span>
            )}
            {user.bio && (
              <Typography variant="body2" className="user-info">
                {user.bio}
              </Typography>
            )}
            {user.location && (
              <Typography variant="body2" className="user-info">
                {user.location}
              </Typography>
            )}
            {user.email && (
              <Typography variant="h6" className="user-info">
                {user.email}
              </Typography>
            )}
            {user.phone && (
              <Typography variant="h6" className="user-info">
                {user.phone}
              </Typography>
            )}
            {user.whatsappNumber && user.whatsappNumber !== user.phone && (
              <Typography variant="body2" className="user-info">
                {`${commonStrings.WHATSAPP_CLIENT}: ${user.whatsappNumber}`}
              </Typography>
            )}
            {user.license && (
              <div className="license">
                <span>{commonStrings.LICENSE}</span>
                <Button size="small" onClick={() => { void helper.openAuthenticatedDocument(`${env.API_HOST.replace(/\/$/, '')}/api/user-license/${user._id}/${encodeURIComponent(user.license!)}`) }}>
                  {commonStrings.VIEW_DOCUMENT}
                </Button>
                <HelpIcon text={helpStrings.USER_U6} />
              </div>
            )}
            {user.type === bookcarsTypes.UserType.User && (
              <div className="client-identity">
                <Typography variant="h6" className="user-info">{commonStrings.IDENTITY}</Typography>
                <Typography variant="body2" className="user-info">
                  {`${commonStrings.CLIENT_TYPE}: ${clientTypeLabel(user.clientType)}`}
                </Typography>
                <Typography variant="body2" className="user-info">
                  {`${commonStrings.CLIENT_STATUS}: ${clientStatusLabel(user.clientStatus)}`}
                </Typography>
                {user.clientStatus === bookcarsTypes.ClientStatus.Blocked && (
                  <Typography variant="body2" className="user-info client-blocked">
                    {commonStrings.CLIENT_BLOCKED_MESSAGE}
                  </Typography>
                )}
                {user.cinNumber && (
                  <Typography variant="body2" className="user-info">
                    {`${commonStrings.CIN_NUMBER}: ${user.cinNumber}`}
                    {user.cinExpiry && ` — ${commonStrings.EXPIRY_DATE}: ${new Date(user.cinExpiry).toLocaleDateString(loggedUser.language)}`}
                    {user.cinExpiry && new Date(user.cinExpiry) < new Date() && ` (${commonStrings.EXPIRED})`}
                  </Typography>
                )}
                {user.passportNumber && (
                  <Typography variant="body2" className="user-info">
                    {`${commonStrings.PASSPORT_NUMBER}: ${user.passportNumber}`}
                    {user.passportExpiry && ` — ${commonStrings.EXPIRY_DATE}: ${new Date(user.passportExpiry).toLocaleDateString(loggedUser.language)}`}
                    {user.passportExpiry && new Date(user.passportExpiry) < new Date() && ` (${commonStrings.EXPIRED})`}
                  </Typography>
                )}
                {user.licenseNumber && (
                  <Typography variant="body2" className="user-info">
                    {`${commonStrings.LICENSE_NUMBER}: ${user.licenseNumber}`}
                    {user.licenseExpiry && ` — ${commonStrings.EXPIRY_DATE}: ${new Date(user.licenseExpiry).toLocaleDateString(loggedUser.language)}`}
                    {user.licenseExpiry && new Date(user.licenseExpiry) < new Date() && ` (${commonStrings.EXPIRED})`}
                  </Typography>
                )}
                {balance && (
                  <>
                    <Typography variant="body2" className="user-info">
                      {`${commonStrings.BALANCE_DUE}: `}<HelpIcon text={helpStrings.USER_U16} />
                      <Link href={`/payments?clientId=${user._id}`} className={balance.outstanding > 0 ? 'client-balance-big' : 'client-balance-zero'}>
                        {bookcarsHelper.formatPrice(balance.outstanding, commonStrings.CURRENCY, loggedUser.language || env.DEFAULT_LANGUAGE)}
                      </Link>
                    </Typography>
                    <Typography variant="body2" className="user-info">
                      {`${commonStrings.OVERDUE_BALANCE}: ${bookcarsHelper.formatPrice(balance.overdue, commonStrings.CURRENCY, loggedUser.language || env.DEFAULT_LANGUAGE)}`}
                    </Typography>
                    <Typography variant="body2" className="user-info">
                      {`${commonStrings.DEPOSIT_HELD}: ${bookcarsHelper.formatPrice(balance.depositHeld, commonStrings.CURRENCY, loggedUser.language || env.DEFAULT_LANGUAGE)}`}
                    </Typography>
                  </>
                )}
                {oldestDue && (
                  <Typography variant="body2" className="user-info">
                    {`${commonStrings.OLDEST_DUE}: `}
                    <Link href={`/payments?clientId=${user._id}`}>
                      {oldestDue.toLocaleDateString(loggedUser.language)}
                    </Link>
                  </Typography>
                )}
                <ClientDocuments user={user} />
              </div>
            )}
            <div className="user-actions">
              {edit && (
                <Button variant="contained" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/update-user?u=${user._id}`)}>
                  {commonStrings.UPDATE}
                </Button>
              )}
              {edit && (
                <Tooltip title={commonStrings.DELETE}>
                  <IconButton aria-label={commonStrings.DELETE} data-id={user._id} onClick={handleDelete}>
                    <DeleteIcon />
                  </IconButton>
                </Tooltip>
              )}
            </div>
          </div>
          <div className="col-2">
            {_suppliers.length > 0 && (
              <BookingList
                containerClassName="user"
                offset={offset}
                loggedUser={loggedUser}
                user={supplier ? undefined : user}
                suppliers={_suppliers}
                statuses={statuses}
                hideDates={env.isMobile}
                checkboxSelection={!env.isMobile}
                hideSupplierColumn={supplier}
                hideDriverColumn={!supplier}
                language={loggedUser.language}
              />
            )}
          </div>
        </div>
      )}
      <Dialog disableEscapeKeyDown maxWidth="xs" open={openDeleteDialog}>
        <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {isClient ? trashStrings.TRASH_CLIENT : ulStrings.DELETE_USER}
          {isClient && trashWarning && (trashWarning.bookingsCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_BOOKINGS}: ${trashWarning.bookingsCount}`}</Typography>
          )}
          {isClient && trashWarning && (trashWarning.paymentsCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_PAYMENTS}: ${trashWarning.paymentsCount} — ${trashWarning.paymentsCollected} MAD`}</Typography>
          )}
          {isClient && (
            <TextField
              label={trashStrings.REASON_LABEL}
              fullWidth
              multiline
              rows={2}
              value={trashReason}
              onChange={(e) => { setTrashReason(e.target.value); setTrashReasonTouched(true) }}
              error={trashReasonTouched && !trashReasonValid}
              helperText={trashReasonTouched && !trashReasonValid ? trashStrings.REASON_REQUIRED : ''}
              margin="normal"
            />
          )}
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={handleCancelDelete} variant="contained" className="btn-secondary">
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmDelete} variant="contained" color="error" disabled={isClient && !trashReasonValid}>
            {commonStrings.DELETE}
          </Button>
        </DialogActions>
      </Dialog>
      {loading && <Backdrop text={commonStrings.LOADING} />}
      {error && <Error />}
      {noMatch && <NoMatch hideHeader />}
    </Layout>
  )
}

export default User
