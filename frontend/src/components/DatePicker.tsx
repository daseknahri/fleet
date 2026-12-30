import React, { useEffect, useId, useState, Ref } from 'react'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { DatePicker as MuiDatePicker } from '@mui/x-date-pickers/DatePicker'
import { fr, enUS, es, arMA } from 'date-fns/locale'
import { TextFieldVariants } from '@mui/material'
import { DateValidationError } from '@mui/x-date-pickers'
import { fieldA11yProps } from '@/utils/fieldA11yCore'

interface DatePickerProps {
  ref?: Ref<HTMLInputElement>
  value?: Date
  label?: string
  minDate?: Date
  maxDate?: Date
  required?: boolean
  // R35 (gap-hunt #2): error/helper wiring (aria-describedby/
  // invalid/errormessage via fieldA11yCore).
  error?: boolean
  helperText?: React.ReactNode
  id?: string
  language?: string
  variant?: TextFieldVariants
  readOnly?: boolean
  onChange?: (value: Date | null) => void
  onError?: (error: DateValidationError, value: Date | null) => void
}

const DatePicker = ({
  ref,
  value: dateValue,
  label,
  minDate: minDateValue,
  maxDate,
  required,
  error,
  helperText,
  id,
  language,
  variant,
  readOnly,
  onChange,
  onError
}: DatePickerProps) => {
  const [value, setValue] = useState<Date | null>(null)
  const autoId = useId().replace(/:/g, '')
  const inputId = id || `date-picker-${autoId}`
  const a11y = fieldA11yProps(inputId, { error, helperText })
  const [minDate, setMinDate] = useState<Date>()

  useEffect(() => {
    setValue(dateValue || null)
  }, [dateValue])

  useEffect(() => {
    if (minDateValue) {
      const _minDate = new Date(minDateValue)
      _minDate.setHours(10, 0, 0, 0)
      setMinDate(_minDate)
    } else {
      setMinDate(undefined)
    }
  }, [minDateValue])

  return (
    <LocalizationProvider adapterLocale={language === 'fr' ? fr : language === 'es' ? es : language === 'ar' ? arMA : enUS} dateAdapter={AdapterDateFns}>
      <MuiDatePicker
        inputRef={ref}
        label={label}
        format="dd/MM/yyyy"
        views={['year', 'month', 'day']}
        value={value}
        readOnly={readOnly}
        onChange={(_value) => {
          if (_value) {
            const date = _value as Date
            date.setHours(10, 0, 0, 0)
          }
          setValue(_value)

          if (onChange) {
            onChange(_value)
          }

          if (_value && minDate && _value < minDate && onError) {
            onError('minDate', _value)
          }
        }}
        onError={onError}
        minDate={minDate}
        maxDate={maxDate}
        slotProps={{
          textField: {
            id: inputId,
            variant: variant || 'standard',
            required,
            error,
            helperText,
            slotProps: {
              htmlInput: { ...a11y.inputProps },
              formHelperText: { id: helperText ? a11y.helperId : undefined },
            },
          },
          actionBar: {
            actions: ['accept', 'cancel', 'clear'],
          },
        }}
      />
    </LocalizationProvider>
  )
}

export default DatePicker
