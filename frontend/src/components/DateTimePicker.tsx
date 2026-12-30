import React, { useEffect, useId, useState } from 'react'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { DateTimePicker as MuiDateTimePicker } from '@mui/x-date-pickers/DateTimePicker'
import { fr, enUS, es, arMA } from 'date-fns/locale'
import { TextFieldVariants } from '@mui/material'
import { DateTimeValidationError, PickersActionBarAction } from '@mui/x-date-pickers'
import { fieldA11yProps } from '@/utils/fieldA11yCore'

interface DateTimePickerProps {
  value?: Date
  label?: string
  minDate?: Date
  maxDate?: Date
  minTime?: Date
  maxTime?: Date
  required?: boolean
  // R35 (gap-hunt #2): error/helper wiring (fieldA11yCore).
  error?: boolean
  helperText?: React.ReactNode
  id?: string
  language?: string
  variant?: TextFieldVariants
  readOnly?: boolean
  showClear?: boolean
  onChange?: (value: Date | null) => void
  onError?: (error: DateTimeValidationError, value: Date | null) => void
}

const DateTimePicker = ({
  value: dateTimeValue,
  label,
  minDate,
  maxDate,
  minTime,
  maxTime,
  required,
  error,
  helperText,
  id,
  variant,
  language,
  readOnly,
  showClear,
  onChange,
  onError
}: DateTimePickerProps) => {
  const [value, setValue] = useState<Date | null>(null)
  const autoId = useId().replace(/:/g, '')
  const inputId = id || `date-time-picker-${autoId}`
  const a11y = fieldA11yProps(inputId, { error, helperText })

  useEffect(() => {
    setValue(dateTimeValue || null)
  }, [dateTimeValue])

  const actions: PickersActionBarAction[] = ['accept', 'cancel']

  if (showClear) {
    actions.push('clear')
  }

  return (
    <LocalizationProvider adapterLocale={language === 'fr' ? fr : language === 'es' ? es : language === 'ar' ? arMA : enUS} dateAdapter={AdapterDateFns}>
      <MuiDateTimePicker
        label={label}
        format="dd/MM/yyyy HH:mm"
        value={value}
        readOnly={readOnly}
        views={['year', 'month', 'day', 'hours', 'minutes']}
        onChange={(_value) => {
          setValue(_value)

          if (onChange) {
            onChange(_value)
          }

          if (_value && minDate) {
            const val = new Date(_value)
            val.setHours(0, 0, 0, 0)
            const min = new Date(minDate)
            min.setHours(0, 0, 0, 0)

            if (val < min && onError) {
              onError('minDate', _value)
            }
          }
        }}
        onError={onError}
        minDate={minDate}
        maxDate={maxDate}
        minTime={minTime}
        maxTime={maxTime}
        timeSteps={{ hours: 1, minutes: 5 }}
        desktopModeMediaQuery="@media (min-width: 601px)"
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
            actions,
          },
        }}
      />
    </LocalizationProvider>
  )
}

export default DateTimePicker
