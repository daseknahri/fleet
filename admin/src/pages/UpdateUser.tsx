import React, { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Input,
  InputLabel,
  FormControl,
  FormHelperText,
  Button,
  Paper,
  Select,
  MenuItem,
  FormControlLabel,
  Switch,
  Checkbox,
} from '@mui/material'
import { Info as InfoIcon } from '@mui/icons-material'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as csStrings } from '@/lang/create-supplier'
import { strings } from '@/lang/update-user'
import * as helper from '@/utils/helper'
import * as UserService from '@/services/UserService'
import * as SupplierService from '@/services/SupplierService'
import NoMatch from './NoMatch'
import Error from '@/components/Error'
import Backdrop from '@/components/SimpleBackdrop'
import Avatar from '@/components/Avatar'
import DatePicker from '@/components/DatePicker'
import DriverLicense from '@/components/DriverLicense'
import ClientDocuments from '@/components/ClientDocuments'
import CompactSection from '@/components/CompactSection'
import { makeSchema, FormFields } from '@/models/UserForm'
import { isPlausiblePhone, isAcceptableWhatsAppNumber } from '@/utils/clientWarnings'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as cuStrings } from '@/lang/create-user'
import SupplierSelectList from '@/components/SupplierSelectList'
import { Alert } from '@mui/material'

import '@/assets/css/update-user.css'

const UpdateUser = () => {
  const navigate = useNavigate()

  const [loggedUser, setLoggedUser] = useState<bookcarsTypes.User>()
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [visible, setVisible] = useState(false)
  const [noMatch, setNoMatch] = useState(false)
  const [admin, setAdmin] = useState(false)
  const [formError, setFormError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [avatar, setAvatar] = useState('')
  const [avatarError, setAvatarError] = useState(false)
  const [existingRecord, setExistingRecord] = useState<{ id: string, fullName?: string } | null>(null)
  const [assignSupplier, setAssignSupplier] = useState<bookcarsTypes.Option | undefined>(undefined)
  const [assignBusy, setAssignBusy] = useState(false)

  const {
    control,
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
    setFocus,
    clearErrors,
    setValue,
    trigger,
  } = useForm<FormFields>({
    resolver: zodResolver(makeSchema(user?.phone, user?.whatsappNumber)),
    mode: 'onBlur',
    defaultValues: {
      type: '',
      fullName: '',
      email: '',
      birthDate: undefined,
      phone: '',
      whatsappNumber: '',
      location: '',
      bio: '',
      payLater: false,
      licenseRequired: false,
      minimumRentalDays: '',
      priceChangeRate: '',
      supplierCarLimit: '',
      notifyAdminOnNewCar: false,
      cinNumber: '',
      passportNumber: '',
      licenseNumber: '',
      clientType: '',
      clientStatus: '',
      companyName: '',
      companyRegistration: '',
      companyContactName: '',
      companyIce: '',
      consentGiven: false,
      consentScope: [],
    },
  })

  const type = useWatch({ control, name: 'type' })
  const fullName = useWatch({ control, name: 'fullName' })
  const email = useWatch({ control, name: 'email' })
  const phone = useWatch({ control, name: 'phone' })
  const whatsappNumber = useWatch({ control, name: 'whatsappNumber' })
  const birthDate = useWatch({ control, name: 'birthDate' })
  const blacklisted = useWatch({ control, name: 'blacklisted' })
  const cinExpiry = useWatch({ control, name: 'cinExpiry' })
  const passportExpiry = useWatch({ control, name: 'passportExpiry' })
  const licenseExpiry = useWatch({ control, name: 'licenseExpiry' })
  const clientType = useWatch({ control, name: 'clientType' })
  const clientStatus = useWatch({ control, name: 'clientStatus' })
  const consentGiven = useWatch({ control, name: 'consentGiven' })
  const consentScope = useWatch({ control, name: 'consentScope' })
  const payLater = useWatch({ control, name: 'payLater' })
  const licenseRequired = useWatch({ control, name: 'licenseRequired' })
  const notifyAdminOnNewCar = useWatch({ control, name: 'notifyAdminOnNewCar' })

  const onBeforeUpload = () => {
    setLoading(true)
  }

  const onAvatarChange = (_avatar: string) => {
    if (loggedUser && user && loggedUser._id === user._id) {
      const _loggedUser = bookcarsHelper.clone(loggedUser)
      _loggedUser.avatar = _avatar

      setLoggedUser(_loggedUser)
    }

    const _user = bookcarsHelper.clone(user)
    _user.avatar = _avatar

    setLoading(false)
    setUser(_user)
    setAvatar(_avatar)

    if (_avatar !== null && type === bookcarsTypes.RecordType.Supplier) {
      setAvatarError(false)
    }
  }

  const handleCancel = async () => {
    navigate('/users')
  }

  const handleResendActivationLink = async () => {
    try {
      const status = await UserService.resend(email, false, type === bookcarsTypes.RecordType.User ? 'frontend' : 'admin')

      if (status === 200) {
        helper.info(commonStrings.ACTIVATION_EMAIL_SENT)
      } else {
        helper.error()
      }
    } catch (err) {
      const duplicate = helper.getDuplicateCreateError(err)
      if (duplicate) {
        const message = duplicate.field === 'email' ? cuStrings.EMAIL_ALREADY_EXISTS
          : duplicate.field === 'passportNumber' ? cuStrings.PASSPORT_ALREADY_EXISTS : cuStrings.CIN_ALREADY_EXISTS
        setError(duplicate.field as 'email' | 'cinNumber' | 'passportNumber', { type: 'server', message })
        setExistingRecord(duplicate.existing ?? null)
        setFocus(duplicate.field as 'email' | 'cinNumber' | 'passportNumber')
      } else {
        helper.error(err)
      }
    } finally {
      submittingRef.current = false
    }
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
              const isAdmin = _loggedUser.type === bookcarsTypes.UserType.Admin
              const isSelfSupplier =
                _user.type === bookcarsTypes.UserType.Supplier &&
                _loggedUser._id?.toString() === _user._id?.toString()
              const isUsersSupplier =
                _user.type === bookcarsTypes.UserType.User &&
                _loggedUser.type === bookcarsTypes.UserType.Supplier &&
                _loggedUser._id?.toString() === _user.supplier?.toString()

              if (!(isAdmin || isSelfSupplier || isUsersSupplier)) {
                setLoading(false)
                setNoMatch(true)
                return
              }

              setLoggedUser(_loggedUser)
              setUser(_user)
              setAdmin(helper.admin(_loggedUser))
              setAvatar(_user.avatar || '')
              setValue('type', _user.type || '')
              setValue('email', _user.email || '')
              setValue('fullName', _user.fullName || '')
              setValue('phone', _user.phone || '')
              setValue('whatsappNumber', _user.whatsappNumber || '')
              setValue('location', _user.location || '')
              setValue('bio', _user.bio || '')
              setValue('birthDate', _user.birthDate ? new Date(_user.birthDate) : undefined)
              setValue('payLater', _user.payLater || false)
              setValue('licenseRequired', _user.licenseRequired || false)
              setValue('minimumRentalDays', _user.minimumRentalDays?.toString() || '')
              setValue('priceChangeRate', _user.priceChangeRate?.toString() || '')
              setValue('supplierCarLimit', _user.supplierCarLimit?.toString() || '')
              setValue('notifyAdminOnNewCar', !!_user.notifyAdminOnNewCar)
              setValue('blacklisted', !!_user.blacklisted)
              setValue('cinNumber', _user.cinNumber || '')
              setValue('cinExpiry', _user.cinExpiry ? new Date(_user.cinExpiry) : undefined)
              setValue('passportNumber', _user.passportNumber || '')
              setValue('passportExpiry', _user.passportExpiry ? new Date(_user.passportExpiry) : undefined)
              setValue('licenseNumber', _user.licenseNumber || '')
              setValue('licenseExpiry', _user.licenseExpiry ? new Date(_user.licenseExpiry) : undefined)
              setValue('clientType', _user.clientType || bookcarsTypes.ClientType.Individual)
              setValue('clientStatus', _user.clientStatus || bookcarsTypes.ClientStatus.Active)
              setValue('companyName', _user.companyName || '')
              setValue('companyRegistration', _user.companyRegistration || '')
              setValue('companyContactName', _user.companyContactName || '')
              setValue('companyIce', _user.companyIce || '')
              setValue('consentGiven', !!_user.consentGiven)
              setValue('consentScope', _user.consentScope || [])
              setVisible(true)
              setLoading(false)
            } else {
              setLoading(false)
              setNoMatch(true)
            }
          } catch (err) {
            helper.error(err)
            setLoading(false)
            setFormError(true)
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

  const validateFullName = async (value?: string) => {
    if (!!value && type === bookcarsTypes.UserType.Supplier && user?.fullName !== value) {
      const status = await SupplierService.validate({ fullName: value })

      if (status !== 200) {
        setError('fullName', { message: csStrings.INVALID_SUPPLIER_NAME })
        setFocus('fullName')
        return false
      }
    }
    return true
  }

  // F5b (W2-05): toggle one consent purpose in the scope array.
  const toggleConsentScope = (scope: string) => {
    const current = consentScope || []
    setValue('consentScope', current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope])
  }

  const submittingRef = useRef(false)
  const onSubmit = async (data: FormFields) => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      if (!user) {
        helper.error()
        return
      }

      if (type === bookcarsTypes.RecordType.Supplier && !avatar) {
        setAvatarError(true)
        setFormError(false)
        return
      }

      const language = UserService.getLanguage()
      const payload: bookcarsTypes.UpdateUserPayload = {
        _id: user._id as string,
        // Adding a real email to a phone-only client is the one email
        // edit this form makes; an existing email stays read-only here.
        email: type === bookcarsTypes.RecordType.User && !user.email && data.email?.trim()
          ? data.email.trim()
          : undefined,
        phone: data.phone || '',
        whatsappNumber: type === bookcarsTypes.RecordType.User
          ? (data.whatsappNumber?.trim() || data.phone || '')
          : undefined,
        location: data.location || '',
        bio: data.bio || '',
        fullName: data.fullName,
        language,
        type: data.type,
        avatar,
        birthDate: data.birthDate,
        minimumRentalDays: data.minimumRentalDays ? Number(data.minimumRentalDays) : undefined,
        priceChangeRate: data.priceChangeRate ? Number(data.priceChangeRate) : undefined,
        supplierCarLimit: data.supplierCarLimit ? Number(data.supplierCarLimit) : undefined,
        notifyAdminOnNewCar: type === bookcarsTypes.RecordType.Supplier ? notifyAdminOnNewCar : undefined,
        blacklisted: data.blacklisted,
      }

      if (type === bookcarsTypes.RecordType.Supplier) {
        payload.payLater = payLater
        payload.licenseRequired = licenseRequired
      }

      if (type === bookcarsTypes.RecordType.User) {
        // GA-PAR-04: client identity pack (customers only).
        payload.cinNumber = data.cinNumber || undefined
        payload.cinExpiry = data.cinExpiry || undefined
        payload.passportNumber = data.passportNumber || undefined
        payload.passportExpiry = data.passportExpiry || undefined
        payload.licenseNumber = data.licenseNumber || undefined
        payload.licenseExpiry = data.licenseExpiry || undefined
        payload.clientType = data.clientType || undefined
        payload.clientStatus = data.clientStatus || undefined
        // F5b (W2-18 / W2-05): company fields + consent. The scope is
        // only meaningful with consent; without it an empty scope is sent.
        payload.companyName = data.companyName || undefined
        payload.companyRegistration = data.companyRegistration || undefined
        payload.companyContactName = data.companyContactName || undefined
        payload.companyIce = data.companyIce?.replace(/[\s-]+/g, '') || undefined
        payload.consentGiven = data.consentGiven
        payload.consentScope = data.consentGiven ? (data.consentScope || []) : []
      }

      const status = await UserService.updateUser(payload)

      if (status === 200) {
        const _user = bookcarsHelper.clone(user) as bookcarsTypes.User
        _user.fullName = data.fullName
        _user.type = type
        setUser(_user)
        helper.info(commonStrings.UPDATED)
        setAvatarError(false)
        setFormError(false)
      } else {
        helper.error()

        setFormError(false)
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const supplier = type === bookcarsTypes.RecordType.Supplier
  const driver = type === bookcarsTypes.RecordType.User
  const activate = admin
    || (loggedUser && user && loggedUser.type === bookcarsTypes.RecordType.Supplier && user.type === bookcarsTypes.RecordType.User && user.supplier as string === loggedUser._id)

  return (
    <Layout onLoad={onLoad} strict>
      {loggedUser && user && visible && (
        <div className="update-user">
          <Paper className="user-form user-form-wrapper" elevation={10}>
            <h1 className="user-form-title">{strings.UPDATE_USER_HEADING}</h1>
            <form onSubmit={handleSubmit(onSubmit)}>
              <Avatar
                type={type}
                mode="update"
                record={user}
                size="large"
                readonly={false}
                onBeforeUpload={onBeforeUpload}
                onChange={onAvatarChange}
                color="disabled"
                className="avatar-ctn"
                hideDelete={type === bookcarsTypes.RecordType.Supplier}
              />

              {supplier && (
                <div className="info">
                  <InfoIcon />
                  <span>{csStrings.RECOMMENDED_IMAGE_SIZE}</span>
                </div>
              )}

              {admin && (
                <FormControl fullWidth margin="dense" style={{ marginTop: supplier ? 0 : 39 }}>
                  <InputLabel className="required">{commonStrings.TYPE}<HelpIcon text={helpStrings.USER_U1} /></InputLabel>
                  <Select
                    label={commonStrings.TYPE}
                    value={type}
                    onChange={(e) => {
                      if (errors.fullName) {
                        clearErrors('fullName')
                      }
                      setValue('type', e.target.value)
                    }}
                    variant="standard"
                    required
                    fullWidth
                  >
                    <MenuItem value={bookcarsTypes.UserType.Admin}>{helper.getUserType(bookcarsTypes.UserType.Admin)}</MenuItem>
                    <MenuItem value={bookcarsTypes.UserType.Supplier}>{helper.getUserType(bookcarsTypes.UserType.Supplier)}</MenuItem>
                    <MenuItem value={bookcarsTypes.UserType.User}>{helper.getUserType(bookcarsTypes.UserType.User)}</MenuItem>
                  </Select>
                </FormControl>
              )}

              <FormControl fullWidth margin="dense">
                <InputLabel className="required">{commonStrings.FULL_NAME}</InputLabel>
                <Input
                  {...register('fullName')}
                  value={fullName}
                  type="text"
                  error={!!errors.fullName}
                  required
                  autoComplete="off"
                  onChange={(e) => {
                    if (errors.fullName) {
                      clearErrors('fullName')
                    }
                    setValue('fullName', e.target.value)
                  }}
                  onBlur={async (e) => {
                    await validateFullName(e.target.value)
                  }}
                />
                <FormHelperText error={!!errors.fullName}>
                  {errors.fullName?.message || helpStrings.USER_U2}
                </FormHelperText>
              </FormControl>

              <FormControl fullWidth margin="dense">
                <InputLabel className={driver && !user.email ? '' : 'required'}>{commonStrings.EMAIL}<HelpIcon text={helpStrings.USER_U3} /></InputLabel>
                <Input
                  {...register('email')}
                  type="text"
                  autoComplete="off"
                  disabled={!(driver && !user.email)}
                  error={!!errors.email}
                />
                {driver && !user.email && (
                  <FormHelperText error={!!errors.email}>
                    {errors.email?.message || commonStrings.EMAIL_OPTIONAL_CLIENT}
                  </FormHelperText>
                )}
              </FormControl>

              <p className="form-help">{helpStrings.USER_U4}</p>
                  <FormControl fullWidth margin="dense">
                <InputLabel className={driver && !email?.trim() ? 'required' : ''}>{commonStrings.PHONE}</InputLabel>
                <Input
                  {...register('phone', {
                    onBlur: () => trigger('phone'),
                  })}
                  type="text"
                  autoComplete="off"
                  error={!!errors.phone}
                  onChange={() => {
                    if (errors.phone) {
                      clearErrors('phone')
                    }
                  }}
                />
                <FormHelperText error={!!errors.phone}>
                  {errors.phone?.message || (phone && user?.phone === phone && !isPlausiblePhone(phone)
                    ? commonStrings.PHONE_EXISTING_INVALID
                    : (driver && !email?.trim() ? commonStrings.PHONE_REQUIRED_NO_EMAIL : ''))}
                </FormHelperText>
              </FormControl>

              {driver && (
                <FormControl fullWidth margin="dense">
                  <InputLabel>{commonStrings.WHATSAPP_CLIENT}</InputLabel>
                  <Input
                    {...register('whatsappNumber', {
                      onBlur: () => trigger('whatsappNumber'),
                    })}
                    type="text"
                    autoComplete="off"
                    placeholder={phone || ''}
                    error={!!errors.whatsappNumber}
                    onChange={() => {
                      if (errors.whatsappNumber) {
                        clearErrors('whatsappNumber')
                      }
                    }}
                  />
                  <FormHelperText error={!!errors.whatsappNumber}>
                    {errors.whatsappNumber?.message || (whatsappNumber && user?.whatsappNumber === whatsappNumber && !isAcceptableWhatsAppNumber(whatsappNumber)
                      ? commonStrings.PHONE_EXISTING_INVALID
                      : commonStrings.WHATSAPP_CLIENT_HINT)}
                  </FormHelperText>
                </FormControl>
              )}

              <FormControl fullWidth margin="dense">
                <FormControlLabel
                  control={(
                    <Switch
                      {...register('blacklisted')}
                      checked={blacklisted}
                      onChange={(e) => {
                        setValue('blacklisted', e.target.checked)
                      }}
                      color="primary"
                    />
                  )}
                  label={commonStrings.BLACKLISTED}
                  title={commonStrings.BLACKLISTED_TOOLTIP}
                />
              </FormControl>

              {driver && (
                <>
                  <FormControl fullWidth margin="dense">
                    <DatePicker
                      label={commonStrings.BIRTH_DATE}
                      value={birthDate}
                      variant="standard"
                      required
                      onChange={(date) => {
                        if (date) {
                          if (errors.birthDate) {
                            clearErrors('birthDate')
                          }
                          setValue('birthDate', date, { shouldValidate: true })
                        }
                      }}
                      language={(user && user.language) || env.DEFAULT_LANGUAGE}
                    />
                    <FormHelperText error={!!errors.birthDate}>{errors.birthDate?.message || helpStrings.USER_U5}</FormHelperText>
                  </FormControl>

                  <CompactSection
                    id="update-client-identity"
                    title={commonStrings.IDENTITY}
                    forceOpen={clientType === bookcarsTypes.ClientType.Company || consentGiven || (!!clientStatus && clientStatus !== bookcarsTypes.ClientStatus.Active)}
                  >
                  <DriverLicense user={user} className="driver-license-field" />
                  <p className="form-help">{helpStrings.USER_U6}</p>

                  <div className="info">
                    <InfoIcon />
                    <span>{strings.IDENTITY_HEADING}</span>
                  </div>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.CLIENT_TYPE}</InputLabel>
                    <Select
                      label={commonStrings.CLIENT_TYPE}
                      value={clientType || bookcarsTypes.ClientType.Individual}
                      onChange={(e) => setValue('clientType', e.target.value)}
                      variant="standard"
                      fullWidth
                    >
                      <MenuItem value={bookcarsTypes.ClientType.Individual}>{commonStrings.CLIENT_TYPE_INDIVIDUAL}</MenuItem>
                      <MenuItem value={bookcarsTypes.ClientType.Company}>{commonStrings.CLIENT_TYPE_COMPANY}</MenuItem>
                    </Select>
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.CLIENT_STATUS}<HelpIcon text={helpStrings.USER_U8} /></InputLabel>
                    <Select
                      label={commonStrings.CLIENT_STATUS}
                      value={clientStatus || bookcarsTypes.ClientStatus.Active}
                      onChange={(e) => setValue('clientStatus', e.target.value)}
                      variant="standard"
                      fullWidth
                    >
                      <MenuItem value={bookcarsTypes.ClientStatus.Active}>{commonStrings.CLIENT_STATUS_ACTIVE}</MenuItem>
                      <MenuItem value={bookcarsTypes.ClientStatus.UnderReview}>{commonStrings.CLIENT_STATUS_UNDER_REVIEW}</MenuItem>
                      <MenuItem value={bookcarsTypes.ClientStatus.Blocked}>{commonStrings.CLIENT_STATUS_BLOCKED}</MenuItem>
                    </Select>
                  </FormControl>

                  {clientType === bookcarsTypes.ClientType.Company && (
                    <>
                      <FormControl fullWidth margin="dense">
                        <InputLabel className="required">{commonStrings.COMPANY_NAME}</InputLabel>
                        <Input {...register('companyName')} type="text" autoComplete="off" error={!!errors.companyName} required />
                        <FormHelperText error={!!errors.companyName}>
                          {errors.companyName?.message || helpStrings.USER_U7}
                        </FormHelperText>
                      </FormControl>

                      <FormControl fullWidth margin="dense">
                        <InputLabel>{commonStrings.COMPANY_REGISTRATION}</InputLabel>
                        <Input {...register('companyRegistration')} type="text" autoComplete="off" />
                      </FormControl>

                      <FormControl fullWidth margin="dense">
                        <InputLabel>{commonStrings.COMPANY_CONTACT_NAME}</InputLabel>
                        <Input {...register('companyContactName')} type="text" autoComplete="off" />
                      </FormControl>

                      <FormControl fullWidth margin="dense">
                        <InputLabel>{cuStrings.COMPANY_ICE}</InputLabel>
                        <Input {...register('companyIce')} type="text" autoComplete="off" inputMode="numeric" error={!!errors.companyIce} />
                        <FormHelperText error={!!errors.companyIce}>
                          {errors.companyIce?.message || cuStrings.COMPANY_ICE_HELP}
                        </FormHelperText>
                      </FormControl>
                    </>
                  )}

                  <FormControl fullWidth margin="dense">
                    <FormControlLabel
                      control={(
                        <Switch
                          {...register('consentGiven')}
                          checked={consentGiven}
                          onChange={(e) => setValue('consentGiven', e.target.checked)}
                          color="primary"
                        />
                      )}
                      label={<>{commonStrings.CONSENT_GIVEN}<HelpIcon text={helpStrings.USER_U9} /></>}
                    />
                  </FormControl>

                  {consentGiven && (
                    <>
                      <FormControl fullWidth margin="dense">
                        <FormControlLabel
                          control={(
                            <Checkbox
                              checked={(consentScope || []).includes('marketing')}
                              onChange={() => toggleConsentScope('marketing')}
                              color="primary"
                            />
                          )}
                          label={commonStrings.CONSENT_SCOPE_MARKETING}
                        />
                      </FormControl>

                      <FormControl fullWidth margin="dense">
                        <FormControlLabel
                          control={(
                            <Checkbox
                              checked={(consentScope || []).includes('processing')}
                              onChange={() => toggleConsentScope('processing')}
                              color="primary"
                            />
                          )}
                          label={commonStrings.CONSENT_SCOPE_PROCESSING}
                        />
                      </FormControl>
                    </>
                  )}

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.CIN_NUMBER}<HelpIcon text={helpStrings.USER_U10} /></InputLabel>
                    <Input {...register('cinNumber')} type="text" autoComplete="off" error={!!errors.cinNumber} />
                    <FormHelperText error={!!errors.cinNumber}>{errors.cinNumber?.message || ''}</FormHelperText>
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <DatePicker
                      label={commonStrings.CIN_EXPIRY}
                      value={cinExpiry || undefined}
                      variant="standard"
                      onChange={(date) => setValue('cinExpiry', date)}
                      language={(user && user.language) || env.DEFAULT_LANGUAGE}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.PASSPORT_NUMBER}<HelpIcon text={helpStrings.USER_U11} /></InputLabel>
                    <Input {...register('passportNumber')} type="text" autoComplete="off" error={!!errors.passportNumber} />
                    <FormHelperText error={!!errors.passportNumber}>{errors.passportNumber?.message || ''}</FormHelperText>
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <DatePicker
                      label={commonStrings.PASSPORT_EXPIRY}
                      value={passportExpiry || undefined}
                      variant="standard"
                      onChange={(date) => setValue('passportExpiry', date)}
                      language={(user && user.language) || env.DEFAULT_LANGUAGE}
                    />
                  </FormControl>

                  <p className="form-help">{helpStrings.USER_U12}</p>
                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.LICENSE_NUMBER}</InputLabel>
                    <Input {...register('licenseNumber')} type="text" autoComplete="off" />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <DatePicker
                      label={commonStrings.LICENSE_EXPIRY}
                      value={licenseExpiry || undefined}
                      variant="standard"
                      onChange={(date) => setValue('licenseExpiry', date)}
                      language={(user && user.language) || env.DEFAULT_LANGUAGE}
                    />
                  </FormControl>

                  <ClientDocuments user={user} className="client-documents-field" />
                  </CompactSection>

                </>
              )}

              {supplier && (
                <>
                  <FormControl fullWidth margin="dense">
                    <FormControlLabel
                      control={(
                        <Switch
                          {...register('payLater')}
                          checked={payLater}
                          onChange={(e) => {
                            setValue('payLater', e.target.checked)
                          }}
                          color="primary"
                        />
                      )}
                      label={<>{commonStrings.PAY_LATER}<HelpIcon text={helpStrings.USER_U14} /></>}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <FormControlLabel
                      control={(
                        <Switch
                          {...register('licenseRequired')}
                          checked={licenseRequired}
                          onChange={(e) => {
                            setValue('licenseRequired', e.target.checked)
                          }}
                          color="primary"
                        />
                      )}
                      label={commonStrings.LICENSE_REQUIRED}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <FormControlLabel
                      control={(
                        <Switch
                          {...register('notifyAdminOnNewCar')}
                          checked={notifyAdminOnNewCar}
                          disabled={loggedUser?.type === bookcarsTypes.UserType.Supplier}
                          onChange={(e) => {
                            setValue('notifyAdminOnNewCar', e.target.checked)
                          }}
                          color="primary"
                        />
                      )}
                      label={commonStrings.NOTIFY_ADMIN_ON_NEW_CAR}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.SUPPLIER_CAR_LIMIT}</InputLabel>
                    <Input
                      {...register('supplierCarLimit')}
                      type="text"
                      autoComplete="off"
                      error={!!errors.supplierCarLimit}
                      onChange={() => {
                        if (errors.supplierCarLimit) {
                          clearErrors('supplierCarLimit')
                        }
                      }}
                    />
                    <FormHelperText error={!!errors.supplierCarLimit}>
                      {errors.supplierCarLimit?.message || ''}
                    </FormHelperText>
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.MIN_RENTAL_DAYS}</InputLabel>
                    <Input
                      {...register('minimumRentalDays')}
                      type="text"
                      autoComplete="off"
                      error={!!errors.minimumRentalDays}
                      onChange={() => {
                        if (errors.minimumRentalDays) {
                          clearErrors('minimumRentalDays')
                        }
                      }}
                    />
                    <FormHelperText error={!!errors.minimumRentalDays}>
                      {errors.minimumRentalDays?.message || ''}
                    </FormHelperText>
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.PRICE_CHANGE_RATE}</InputLabel>
                    <Input
                      {...register('priceChangeRate')}
                      type="text"
                      autoComplete="off"
                      error={!!errors.priceChangeRate}
                      onChange={() => {
                        if (errors.priceChangeRate) {
                          clearErrors('priceChangeRate')
                        }
                      }}
                    />
                    <FormHelperText error={!!errors.priceChangeRate}>
                      {errors.priceChangeRate?.message || ''}
                    </FormHelperText>
                  </FormControl>
                </>
              )}

              <CompactSection id="update-client-more" title={cuStrings.MORE_OPTIONAL}>
              <p className="form-help">{helpStrings.USER_U13}</p>
                  <FormControl fullWidth margin="dense">
                <InputLabel>{commonStrings.LOCATION}</InputLabel>
                <Input
                  {...register('location')}
                  type="text"
                  autoComplete="off"
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <InputLabel>{commonStrings.BIO}</InputLabel>
                <Input
                  {...register('bio')}
                  type="text"
                  autoComplete="off"
                />
              </FormControl>

              {activate && !!user.email && (
                <FormControl fullWidth margin="dense" className="resend-activation-link">
                  <p className="form-help">{helpStrings.USER_U18}</p>
                    <Button
                    variant="outlined"
                    onClick={handleResendActivationLink}
                  >
                    {commonStrings.RESEND_ACTIVATION_LINK}
                  </Button>
                </FormControl>
              )}

              </CompactSection>

              {existingRecord && (
                <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => navigate(`/update-user?u=${existingRecord.id}`)}>{cuStrings.OPEN_EXISTING_RECORD}</Button>}>
                  {existingRecord.fullName || cuStrings.EMAIL_ALREADY_EXISTS}
                </Alert>
              )}
              {admin && driver && user && !user.supplier && (
                <div>
                  <FormControl fullWidth margin="dense">
                    <SupplierSelectList label={blStrings.SUPPLIER} required variant="standard" onChange={(values) => setAssignSupplier(values.length > 0 ? values[0] as bookcarsTypes.Option : undefined)} />
                  </FormControl>
                  <Button variant="outlined" size="small" disabled={!assignSupplier || assignBusy} onClick={async () => {
                    if (!assignSupplier?._id || !user._id) return
                    setAssignBusy(true)
                    try { await UserService.assignClientAgency(user._id, assignSupplier._id); setUser({ ...user, supplier: assignSupplier._id }); helper.info(commonStrings.UPDATED) } catch (err) { helper.error(err) } finally { setAssignBusy(false) }
                  }}>{blStrings.SUPPLIER}</Button>
                </div>
              )}
              <div className="buttons">
                {!(driver && !user.email) && (
                  <Button variant="outlined" className="btn-margin btn-margin-bottom" size="small" onClick={() => navigate(`/change-password?u=${user._id}`)}>
                    {commonStrings.RESET_PASSWORD}
                  </Button>
                )}

                <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" size="small" disabled={isSubmitting}>
                  {commonStrings.SAVE}
                </Button>

                <Button variant="outlined" className="btn-margin-bottom" size="small" onClick={handleCancel}>
                  {commonStrings.CANCEL}
                </Button>
              </div>

              <div className="form-error">
                {formError && <Error message={commonStrings.GENERIC_ERROR} />}
                {avatarError && <Error message={commonStrings.IMAGE_REQUIRED} />}
              </div>
            </form>
          </Paper>
        </div>
      )}
      {(loading || isSubmitting) && <Backdrop text={commonStrings.PLEASE_WAIT} disableMargin />}
      {formError && !visible && <Error message={commonStrings.GENERIC_ERROR} />}
      {noMatch && <NoMatch hideHeader />}
    </Layout>
  )
}

export default UpdateUser
