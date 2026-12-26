import React, { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Input,
  InputLabel,
  FormControl,
  FormHelperText,
  Button,
  Paper
} from '@mui/material'
import { useForm, useFieldArray } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/create-country'
import * as CountryService from '@/services/CountryService'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'
import { UserContextType, useUserContext } from '@/context/UserContext'
import { schema, FormFields } from '@/models/CountryForm'
import SupplierSelectList from '@/components/SupplierSelectList'
import { Supplier } from '@/models/common'

import '@/assets/css/create-country.css'

const CreateCountry = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageLocations)
  const { user } = useUserContext() as UserContextType
  const [visible, setVisible] = useState(false)
  const [supplierError, setSupplierError] = useState(false)

  const defaultNames = env._LANGUAGES.map(language => ({
    language: language.code,
    name: ''
  }))

  // Initialize React Hook Form
  const {
    control,
    handleSubmit,
    register,
    setError,
    setValue,
    formState: { errors, isSubmitting },
    reset,
    setFocus,
  } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onSubmit',
    defaultValues: {
      names: defaultNames,
      supplier: undefined,
    },
  })

  // Use fieldArray to handle the dynamic array of names
  const { fields } = useFieldArray({
    control,
    name: 'names',
  })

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
      // Harden 26 Dec 2026 (P1) - only filled languages are
      // validated. Validating every language sent the empty ones to
      // the API, which 400s 'Invalid name or language'; axios
      // rejected, Promise.all rejected, and a country named in one
      // language could never be created. A 400 on a filled name is
      // the field error below, not a server toast.
      let isValid = true
      const validationPromises = data.names.map((name, index) => {
        if (!name.name || !name.name.trim()) {
          return Promise.resolve(true)
        }
        return CountryService.validate(name).then((status) => {
          if (status !== 200) {
            setError(`names.${index}.name`, {
              type: 'manual',
              message: strings.INVALID_COUNTRY
            })
            setFocus(`names.${index}.name`)
            isValid = false
          }
          return status === 200
        }).catch((err: { response?: { status?: number } }) => {
          if (err?.response?.status === 400) {
            setError(`names.${index}.name`, {
              type: 'manual',
              message: strings.INVALID_COUNTRY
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
        const payload: bookcarsTypes.UpsertCountryPayload = {
          names: data.names,
          supplier: helper.supplier(user) ? user?._id : data.supplier?._id,
        }
        const status = await CountryService.create(payload)

        if (status === 200) {
          // Reset form and show success message
          reset()
          helper.info(strings.COUNTRY_CREATED)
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


  if (accessDenied) {
    return (
      <Layout onLoad={onLoad} strict>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout onLoad={onLoad} strict>
      <div className="create-country">
        <Paper className="country-form country-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
          <h1 className="country-form-title">{strings.NEW_COUNTRY_HEADING}</h1>
          <form onSubmit={handleSubmit(onSubmit)}>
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
            {fields.map((field, index) => (
              <FormControl key={field.id} fullWidth margin="dense">
                <InputLabel className="required">{`${commonStrings.NAME} (${env._LANGUAGES[index].label})`}</InputLabel>
                <Input
                  type="text"
                  error={!!errors.names?.[index]?.name}
                  {...register(`names.${index}.name`)}
                  autoComplete="off"
                />
                <FormHelperText error={!!errors.names?.[index]?.name}>
                  {errors.names?.[index]?.name?.message || ''}
                </FormHelperText>
              </FormControl>
            ))}

            <div className="buttons">
              <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" size="small" disabled={isSubmitting}>
                {commonStrings.CREATE}
              </Button>
              <Button
                variant="contained"
                className="btn-secondary btn-margin-bottom"
                size="small"
                onClick={() => navigate('/countries')}
              >
                {commonStrings.CANCEL}
              </Button>
            </div>
          </form>
        </Paper>
      </div>
    </Layout>
  )
}

export default CreateCountry
