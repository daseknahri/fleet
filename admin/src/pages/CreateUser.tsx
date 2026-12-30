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
  Alert,
} from '@mui/material'
import { Info as InfoIcon } from '@mui/icons-material'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import CompactSection from '@/components/CompactSection'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as csStrings } from '@/lang/create-supplier'
import { strings } from '@/lang/create-user'
import * as helper from '@/utils/helper'
import * as UserService from '@/services/UserService'
import * as SupplierService from '@/services/SupplierService'
import Error from '@/components/Error'
import Backdrop from '@/components/SimpleBackdrop'
import Avatar from '@/components/Avatar'
import DatePicker from '@/components/DatePicker'
import DriverLicense from '@/components/DriverLicense'
import PaperScanReview from '@/components/PaperScanReview'
import { schema, FormFields } from '@/models/UserForm'
import { strings as blStrings } from '@/lang/booking-list'
import SupplierSelectList from '@/components/SupplierSelectList'

import '@/assets/css/create-user.css'

const CreateUser = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageClients) && !agencyPermissions.can(AgencyPermission.ManageAgencyProfile)
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [admin, setAdmin] = useState(false)
  const [formError, setFormError] = useState(false)
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [avatar, setAvatar] = useState('')
  const [avatarError, setAvatarError] = useState(false)
  const [license, setLicense] = useState<string | undefined>()
  // Create-user 409 fix: existing record named by a duplicate
  // refusal (only when the backend may reveal it) + email focus ref
  // (the email input is intentionally not react-hook-form registered).
  const [existingRecord, setExistingRecord] = useState<{ id: string, fullName?: string } | null>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const [pickedSupplier, setPickedSupplier] = useState<bookcarsTypes.Option | undefined>(undefined)
  const [platformClient, setPlatformClient] = useState(false)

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
    resolver: zodResolver(schema),
    mode: 'onBlur',
    defaultValues: {
      type: '',
      fullName: '',
      email: '',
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
      clientType: bookcarsTypes.ClientType.Individual,
      clientStatus: bookcarsTypes.ClientStatus.Active,
      companyName: '',
      companyRegistration: '',
      companyContactName: '',
      companyIce: '',
      consentGiven: false,
      consentScope: [],
    },
  })

  const type = useWatch({ control, name: 'type' })
  const cinExpiry = useWatch({ control, name: 'cinExpiry' })
  const passportExpiry = useWatch({ control, name: 'passportExpiry' })
  const licenseExpiry = useWatch({ control, name: 'licenseExpiry' })
  const clientType = useWatch({ control, name: 'clientType' })
  const clientStatus = useWatch({ control, name: 'clientStatus' })
  const consentGiven = useWatch({ control, name: 'consentGiven' })
  const consentScope = useWatch({ control, name: 'consentScope' })
  const payLater = useWatch({ control, name: 'payLater' })
  const licenseRequired = useWatch({ control, name: 'licenseRequired' })
  const phone = useWatch({ control, name: 'phone' })
  const email = useWatch({ control, name: 'email' })
  const notifyAdminOnNewCar = useWatch({ control, name: 'notifyAdminOnNewCar' })

  const onBeforeUpload = () => {
    setLoading(true)
  }

  const onAvatarChange = (_avatar: string) => {
    setLoading(false)
    setAvatar(_avatar)

    if (_avatar !== null && type === bookcarsTypes.UserType.Supplier) {
      setAvatarError(false)
    }
  }

  const handleCancel = async () => {
    const returnToClients = new URLSearchParams(window.location.search).get('from') === 'clients'
    const returnRoute = returnToClients ? '/clients' : '/users'
    try {
      if (avatar) {
        await UserService.deleteTempAvatar(avatar)
      }

      if (license) {
        await UserService.deleteTempLicense(license)
      }

      navigate(returnRoute)
    } catch {
      navigate(returnRoute)
    }
  }

  const onLoad = (_user?: bookcarsTypes.User) => {
    if (_user && _user.verified) {
      const _admin = helper.admin(_user)
      setUser(_user)
      setAdmin(_admin)
      const params = new URLSearchParams(window.location.search)
      const clientFlow = params.get('from') === 'clients'
      setValue('type', _admin && !clientFlow ? '' : bookcarsTypes.UserType.User)
      setVisible(true)
    }
  }

  const validateFullName = async (value?: string) => {
    if (!!value && type === bookcarsTypes.UserType.Supplier) {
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

      if (type === bookcarsTypes.UserType.Supplier && !avatar) {
        setAvatarError(true)
        setFormError(false)
        return
      }

      const language = UserService.getLanguage()
      const supplier = admin ? (type === bookcarsTypes.UserType.User && !platformClient ? pickedSupplier?._id : undefined) : user._id

      const payload: bookcarsTypes.CreateUserPayload = {
        // Phone-only walk-in client: no email is sent (never invented).
        email: data.email?.trim() || undefined,
        phone: data.phone || '',
        // WhatsApp defaults to the phone; a separate number wins.
        whatsappNumber: type === bookcarsTypes.UserType.User
          ? (data.whatsappNumber?.trim() || data.phone || undefined)
          : undefined,
        location: data.location || '',
        bio: data.bio || '',
        fullName: data.fullName,
        type: data.type,
        avatar,
        birthDate: data.birthDate,
        language,
        supplier,
        license,
        minimumRentalDays: data.minimumRentalDays ? Number(data.minimumRentalDays) : undefined,
        priceChangeRate: data.priceChangeRate ? Number(data.priceChangeRate) : undefined,
        supplierCarLimit: data.supplierCarLimit ? Number(data.supplierCarLimit) : undefined,
        notifyAdminOnNewCar: type === bookcarsTypes.UserType.Supplier ? data.notifyAdminOnNewCar : undefined,
      }

      if (type === bookcarsTypes.UserType.Supplier) {
        payload.payLater = data.payLater
        payload.licenseRequired = data.licenseRequired
      }

      if (type === bookcarsTypes.UserType.User) {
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

      setExistingRecord(null)
      const formStatus = await UserService.create(payload)

      if (formStatus === 200) {
        navigate(new URLSearchParams(window.location.search).get('from') === 'clients' ? '/clients' : '/users')
      } else {
        setFormError(true)
      }
    } catch (err) {
      // Create-user 409 fix: duplicate email / identity is a field
      // error with guidance (and an open-existing action when the
      // backend names the record), never the generic toast.
      const duplicate = helper.getDuplicateCreateError(err)
      if (duplicate) {
        const message = duplicate.field === 'email'
          ? strings.EMAIL_ALREADY_EXISTS
          : duplicate.field === 'passportNumber'
            ? strings.PASSPORT_ALREADY_EXISTS
            : strings.CIN_ALREADY_EXISTS
        setError(duplicate.field as 'email' | 'cinNumber' | 'passportNumber', { type: 'server', message })
        setExistingRecord(duplicate.existing ?? null)
        setFormError(false)
        if (duplicate.field === 'email') {
          emailInputRef.current?.focus()
          emailInputRef.current?.select()
        } else {
          setFocus(duplicate.field as 'cinNumber' | 'passportNumber')
        }
      } else {
        helper.error(err)
      }
    } finally {
      submittingRef.current = false
    }
  }

  const supplier = type === bookcarsTypes.UserType.Supplier
  const driver = type === bookcarsTypes.UserType.User


  if (accessDenied) {
    return (
      <Layout onLoad={onLoad} strict>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout onLoad={onLoad} strict>
      {user && (
        <div className="create-user">
          <Paper className="user-form user-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
            <h1 className="user-form-title">{new URLSearchParams(window.location.search).get('from') === 'clients' ? strings.CREATE_CLIENT_HEADING : strings.CREATE_USER_HEADING}</h1>
            <form onSubmit={handleSubmit(onSubmit)}>
              <Avatar
                type={type}
                mode="create"
                record={null}
                size="large"
                readonly={false}
                onBeforeUpload={onBeforeUpload}
                onChange={onAvatarChange}
                color="disabled"
                className="avatar-ctn"
              />

              {supplier && (
                <div className="info">
                  <InfoIcon />
                  <span>{csStrings.RECOMMENDED_IMAGE_SIZE}</span>
                </div>
              )}

              {admin && new URLSearchParams(window.location.search).get('from') !== 'clients' && (
                <FormControl fullWidth margin="dense" style={{ marginTop: supplier ? 0 : 39 }}>
                  <InputLabel className="required">{commonStrings.TYPE}</InputLabel>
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
                  // {...register('fullName')}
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
                <InputLabel className={driver ? '' : 'required'}>{commonStrings.EMAIL}</InputLabel>
                <Input
                  // {...register('email')}
                  inputRef={emailInputRef}
                  onChange={(e) => {
                    if (errors.email) {
                      clearErrors('email')
                    }
                    setExistingRecord(null)
                    setValue('email', e.target.value)
                  }}
                  onBlur={async () => {
                    await trigger('email')
                  }}
                  type="text"
                  autoComplete="off"
                  required={!driver}
                  error={!!errors.email}
                />
                <FormHelperText error={!!errors.email}>
                  {errors.email?.message || (driver ? commonStrings.EMAIL_OPTIONAL_CLIENT : helpStrings.USER_U3)}
                </FormHelperText>
              </FormControl>

              {driver && (
                <>
                  <FormControl fullWidth margin="dense">
                    <DatePicker
                      label={commonStrings.BIRTH_DATE}
                      variant="standard"
                      required
                      onChange={(birthDate) => {
                        if (birthDate) {
                          if (errors.birthDate) {
                            clearErrors('birthDate')
                          }
                          setValue('birthDate', birthDate, { shouldValidate: true })
                        }
                      }}
                      language={(user && user.language) || env.DEFAULT_LANGUAGE}
                    />
                    <FormHelperText error={!!errors.birthDate}>{errors.birthDate?.message || helpStrings.USER_U5}</FormHelperText>
                  </FormControl>

                  <DriverLicense
                    className="driver-license-field"
                    onUpload={(filename: string) => {
                      setLicense(filename)
                    }}
                  />
                  <p className="form-help">{helpStrings.USER_U6}</p>

                  <div className="info">
                    <InfoIcon />
                    <span>{strings.IDENTITY_HEADING}</span>
                  </div>

                  <PaperScanReview
                    allowedFields={['fullName', 'birthDate', 'location', 'cinNumber', 'cinExpiry', 'licenseNumber', 'licenseExpiry']}
                    onApply={(values) => {
                      // Paper scan proposals only fill this open form;
                      // nothing is saved until the operator presses Save.
                      const dateFields = ['birthDate', 'cinExpiry', 'licenseExpiry']
                      for (const [field, value] of Object.entries(values)) {
                        if (dateFields.includes(field)) {
                          const date = new Date(`${value}T00:00:00`)
                          if (!Number.isNaN(date.getTime())) {
                            setValue(field as 'birthDate' | 'cinExpiry' | 'licenseExpiry', date, { shouldValidate: true })
                          }
                        } else {
                          setValue(field as 'fullName' | 'location' | 'cinNumber' | 'licenseNumber', value, { shouldValidate: true })
                        }
                      }
                    }}
                  />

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

                  {/* App-shape simple client: name/contact/identity
                      first; status, company papers, consent, address
                      and bio behind one More fold. It force-opens
                      when company/consent/non-active state needs it,
                      so required company fields never hide. */}
                  <CompactSection
                    id="create-client-more"
                    title={strings.MORE_OPTIONAL}
                    forceOpen={clientType === bookcarsTypes.ClientType.Company || consentGiven || (!!clientStatus && clientStatus !== bookcarsTypes.ClientStatus.Active)}
                  >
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
                        <InputLabel>{strings.COMPANY_ICE}</InputLabel>
                        <Input {...register('companyIce')} type="text" autoComplete="off" inputMode="numeric" error={!!errors.companyIce} />
                        <FormHelperText error={!!errors.companyIce}>
                          {errors.companyIce?.message || strings.COMPANY_ICE_HELP}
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
                  </CompactSection>

                  <CompactSection id="create-client-identity" title={commonStrings.IDENTITY}>
                  <FormControl fullWidth margin="dense">
                    <InputLabel>{commonStrings.CIN_NUMBER}</InputLabel>
                    <Input {...register('cinNumber')} type="text" autoComplete="off" error={!!errors.cinNumber} />
                    <FormHelperText error={!!errors.cinNumber}>
                      {errors.cinNumber?.message || helpStrings.USER_U10}
                    </FormHelperText>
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
                    <InputLabel>{commonStrings.PASSPORT_NUMBER}</InputLabel>
                    <Input {...register('passportNumber')} type="text" autoComplete="off" error={!!errors.passportNumber} />
                    <FormHelperText error={!!errors.passportNumber}>
                      {errors.passportNumber?.message || helpStrings.USER_U11}
                    </FormHelperText>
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
                  </CompactSection>
                </>
              )}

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
                  {errors.phone?.message || (driver && !email?.trim() ? commonStrings.PHONE_REQUIRED_NO_EMAIL : '')}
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
                    {errors.whatsappNumber?.message || commonStrings.WHATSAPP_CLIENT_HINT}
                  </FormHelperText>
                </FormControl>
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
                          disabled={user?.type === bookcarsTypes.UserType.Supplier}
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

              {admin && driver && (
                <>
                  <FormControlLabel control={<Switch checked={platformClient} onChange={(e) => setPlatformClient(e.target.checked)} />} label={strings.PLATFORM_CLIENT} />
                  {!platformClient && (
                    <FormControl fullWidth margin="dense">
                      <SupplierSelectList label={blStrings.SUPPLIER} required variant="standard" onChange={(values) => setPickedSupplier(values.length > 0 ? values[0] as bookcarsTypes.Option : undefined)} />
                    </FormControl>
                  )}
                </>
              )}
              <div className="buttons">
                <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" size="small" disabled={isSubmitting || (admin && driver && !platformClient && !pickedSupplier)}>
                  {commonStrings.CREATE}
                </Button>
                <Button variant="contained" className="btn-secondary btn-margin-bottom" size="small" onClick={handleCancel}>
                  {commonStrings.CANCEL}
                </Button>
              </div>

              <div className="form-error">
                {existingRecord && (
                  <Alert
                    severity="warning"
                    action={(
                      <Button
                        color="inherit"
                        size="small"
                        onClick={() => navigate(`/update-user?u=${existingRecord.id}`)}
                      >
                        {strings.OPEN_EXISTING_RECORD}
                      </Button>
                    )}
                  >
                    {existingRecord.fullName || strings.EMAIL_ALREADY_EXISTS}
                  </Alert>
                )}
                {formError && <Error message={commonStrings.GENERIC_ERROR} />}
                {avatarError && <Error message={commonStrings.IMAGE_REQUIRED} />}
              </div>
            </form>
          </Paper>
        </div>
      )}
      {(loading || isSubmitting) && <Backdrop text={commonStrings.PLEASE_WAIT} disableMargin />}
    </Layout>
  )
}

export default CreateUser
