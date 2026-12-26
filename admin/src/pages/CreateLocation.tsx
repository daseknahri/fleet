import React, { useRef, useState } from 'react'
import {
  InputLabel,
  FormControl,
  FormHelperText,
  Button,
  Paper,
  Input
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { useForm, useFieldArray, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/create-location'
import * as LocationService from '@/services/LocationService'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'
import CountrySelectList from '@/components/CountrySelectList'
import Avatar from '@/components/Avatar'
import Backdrop from '@/components/SimpleBackdrop'
import ParkingSpotEditList from '@/components/ParkingSpotEditList'
import PositionInput from '@/components/PositionInput'
import { UserContextType, useUserContext } from '@/context/UserContext'
import { schema, ParkingSpot, FormFields } from '@/models/LocationForm'
import LocationSelectList from '@/components/LocationSelectList'
import SupplierSelectList from '@/components/SupplierSelectList'
import { Option, Supplier } from '@/models/common'

import '@/assets/css/create-location.css'

const CreateLocation = () => {
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageLocations)
  const { user } = useUserContext() as UserContextType
  const [visible, setVisible] = useState(false)
  const [supplierError, setSupplierError] = useState(false)
  const [loading, setLoading] = useState(false)

  // Initialize form with React Hook Form and Zod validation
  const {
    control,
    register,
    handleSubmit,
    setValue,
    reset,
    setError,
    formState: { errors, isSubmitting },
    clearErrors,
    setFocus,
  } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onSubmit',
    defaultValues: {
      country: undefined,
      supplier: undefined,
      names: env._LANGUAGES.map(lang => ({ language: lang.code, name: '' })),
      latitude: '',
      longitude: '',
      parkingSpots: [],
      image: undefined,
      parentLocation: undefined,
    }
  })

  const country = useWatch({
    control,
    name: 'country'
  })

  // Use field array for names and parking spots
  const { fields: nameFields } = useFieldArray({
    control,
    name: 'names'
  })

  const { fields: parkingSpotFields, append: appendParkingSpot, update: updateParkingSpot, remove: removeParkingSpot } = useFieldArray({
    control,
    name: 'parkingSpots'
  })

  // Watch values from the form
  const watchImage = useWatch({
    control,
    name: 'image'
  })

  const parentLocation = useWatch({
    control,
    name: 'parentLocation'
  })

  const handleBeforeUpload = () => {
    setLoading(true)
  }

  const handleImageChange = (_image: bookcarsTypes.Location | string | null) => {
    setLoading(false)
    setValue('image', _image as string)
  }

  const submittingRef = useRef(false)
  const onSubmit = async (data: FormFields) => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      if (user?.type === bookcarsTypes.RecordType.Admin && !data.supplier?._id) {
        setError('supplier', { type: 'manual', message: commonStrings.REQUIRED })
        setSupplierError(true)
        return
      }
      if (!data.names.some((name) => name.name && name.name.trim().length > 0)) {
        setError('names.0.name', { type: 'manual', message: commonStrings.REQUIRED })
        setFocus('names.0.name')
        return
      }
      // Harden 26 Dec 2026 (P1) - see CreateCountry: empty
      // languages are skipped (the API 400s them and the rejection
      // blocked creation); a 400 on a filled name is a field error.
      let isValid = true
      const validationPromises = data.names.map((name, index) => {
        if (!name.name || !name.name.trim()) {
          return Promise.resolve(true)
        }
        return LocationService.validate({ language: name.language, name: name.name }).then((status) => {
          if (status !== 200) {
            setError(`names.${index}.name`, {
              type: 'manual',
              message: strings.INVALID_LOCATION
            })
            setFocus(`names.${index}.name`)
            isValid = false
          }
          return status === 200
        }).catch((err: { response?: { status?: number } }) => {
          if (err?.response?.status === 400) {
            setError(`names.${index}.name`, {
              type: 'manual',
              message: strings.INVALID_LOCATION
            })
            setFocus(`names.${index}.name`)
            isValid = false
            return false
          }
          throw err
        })
      })

      await Promise.all(validationPromises)

      if (isValid) {
        const payload: bookcarsTypes.UpsertLocationPayload = {
          country: data.country?._id!,
          latitude: data.latitude ? Number(data.latitude) : undefined,
          longitude: data.longitude ? Number(data.longitude) : undefined,
          names: data.names,
          image: data.image,
          parkingSpots: data.parkingSpots as bookcarsTypes.ParkingSpot[] || [],
          supplier: helper.supplier(user) ? user?._id : data.supplier?._id,
          parentLocation: data.parentLocation?._id || undefined,
        }

        const status = await LocationService.create(payload)

        if (status === 200) {
          reset({
            country: undefined,
            supplier: undefined,
            names: env._LANGUAGES.map(lang => ({ language: lang.code, name: '' })),
            latitude: '',
            longitude: '',
            parkingSpots: [],
            image: undefined,
            parentLocation: undefined,
          })
          helper.info(strings.LOCATION_CREATED)
        } else {
          helper.error()
        }
      }
    } catch (err) {
      helper.error(err)
    } finally {
      submittingRef.current = false
    }
  }

  const onLoad = () => {
    setVisible(true)
  }

  const handleCancel = async () => {
    if (watchImage) {
      await LocationService.deleteTempImage(watchImage)
    }
    window.location.href = '/locations'
  }


  if (accessDenied) {
    return (
      <Layout onLoad={onLoad} strict>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout onLoad={onLoad} strict>
      <div className="create-location">
        <Paper className="location-form location-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
          <h1 className="location-form-title">{strings.NEW_LOCATION_HEADING}</h1>
          <form onSubmit={handleSubmit(onSubmit)}>
            <Avatar
              type={bookcarsTypes.RecordType.Location}
              avatar={watchImage}
              mode="create"
              record={null}
              size="large"
              readonly={false}
              onBeforeUpload={handleBeforeUpload}
              onChange={handleImageChange}
              color="disabled"
              className="avatar-ctn"
            />

            <FormControl fullWidth margin="dense" error={!!errors.country}>
              <CountrySelectList
                label={strings.COUNTRY}
                variant="standard"
                onChange={(countries: bookcarsTypes.Option[]) => {
                  const _country = countries.length > 0 ? countries[0] as bookcarsTypes.Country : undefined
                  setValue('country', _country as Option || undefined)
                }}
                value={country}
                required
              />
              {errors.country && (
                <FormHelperText>{errors.country.message}</FormHelperText>
              )}
            </FormControl>

            {user?.type === bookcarsTypes.RecordType.Admin && (
              <FormControl fullWidth margin="dense" error={!!errors.supplier || supplierError}>
                <SupplierSelectList
                  label={commonStrings.SUPPLIER}
                  variant="standard"
                  onChange={(values: bookcarsTypes.Option[]) => {
                    setSupplierError(false)
                    setValue('supplier', values.length > 0 ? values[0] as unknown as Supplier : undefined)
                  }}
                />
                {(errors.supplier || supplierError) && (
                  <FormHelperText>{errors.supplier?.message || commonStrings.REQUIRED}</FormHelperText>
                )}
              </FormControl>
            )}

            <LocationSelectList
              label={strings.PARENT_LOCATION}
              variant="standard"
              value={parentLocation}
              onChange={(locations: bookcarsTypes.Option[]) => {
                setValue('parentLocation', locations.length > 0 ? locations[0] as Option : undefined)
              }}
            />

            {nameFields.map((field, index) => (
              <FormControl key={field.id} fullWidth margin="dense">
                <InputLabel className="required">{`${commonStrings.NAME} (${env._LANGUAGES[index].label})`}</InputLabel>

                <Input
                  {...register(`names.${index}.name`)}
                  onChange={() => {
                    if (errors.names?.[index]?.name) {
                      clearErrors(`names.${index}.name`)
                    }
                  }}
                  error={!!errors.names?.[index]?.name}
                />

                <FormHelperText error={!!errors.names?.[index]?.name}>
                  {errors.names?.[index]?.name?.message || ''}
                </FormHelperText>
              </FormControl>
            ))}

            <FormControl fullWidth margin="dense">
              <InputLabel>{commonStrings.LATITUDE}</InputLabel>
              <PositionInput
                {...register('latitude')}
              />
            </FormControl>

            <FormControl fullWidth margin="dense" >
              <InputLabel>{commonStrings.LONGITUDE}</InputLabel>
              <PositionInput
                {...register('longitude')}
              />
            </FormControl>

            <ParkingSpotEditList
              title={strings.PARKING_SPOTS}
              values={parkingSpotFields as bookcarsTypes.ParkingSpot[]}
              onAdd={(value) => {
                const parkingSpot: ParkingSpot = {
                  values: value.values?.map((v) => ({ value: v.value!, language: v.language })) || [],
                  latitude: value.latitude as string,
                  longitude: value.longitude as string,
                }
                appendParkingSpot(parkingSpot)
              }}
              onUpdate={(value, index) => {
                const parkingSpot: ParkingSpot = {
                  values: value.values?.map((v) => ({ value: v.value!, language: v.language })) || [],
                  latitude: value.latitude as string,
                  longitude: value.longitude as string,
                }
                updateParkingSpot(index, parkingSpot)
              }}
              onDelete={(_, index) => removeParkingSpot(index)}
            />

            <div className="buttons">
              <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" size="small" disabled={isSubmitting}>
                {commonStrings.CREATE}
              </Button>
              <Button
                variant="contained"
                className="btn-secondary btn-margin-bottom"
                size="small"
                onClick={handleCancel}
              >
                {commonStrings.CANCEL}
              </Button>
            </div>
          </form>
        </Paper>
      </div>

      {loading && <Backdrop text={commonStrings.PLEASE_WAIT} />}
    </Layout>
  )
}

export default CreateLocation
