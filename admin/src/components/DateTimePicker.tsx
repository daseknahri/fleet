import React, { useEffect, useId, useState } from 'react'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { DateTimePicker as MuiDateTimePicker } from '@mui/x-date-pickers/DateTimePicker'
import { fr, enUS, es } from 'date-fns/locale'
import { TextFieldVariants } from '@mui/material'
import { DateTimeValidationError, PickersActionBarAction } from '@mui/x-date-pickers'
import { strings as commonStrings } from '@/lang/common'
import { fieldA11yProps } from '@/utils/fieldA11yCore'

interface DateTimePickerProps {
  value?: Date
  label?: string
  minDate?: Date
  maxDate?: Date
  required?: boolean
  // R35 (gap-hunt #2): caller error/helper wiring
  // (fieldA11yCore); the built-in required error stays as the
  // fallback when the caller passes neither.
  error?: boolean
  helperText?: React.ReactNode
  id?: string
  language?: string
  variant?: TextFieldVariants
  readOnly?: boolean
  showClear?: boolean
  // R9-61 - grey out reserved days (the caller owns the predicate).
  shouldDisableDate?: (date: Date) => boolean
  onChange?: (value: Date | null) => void
  onError?: (error: DateTimeValidationError, value: Date | null) => void
}

const DateTimePicker = ({
  value: dateTimeValue,
  label,
  minDate,
  maxDate,
  required,
  error,
  helperText,
  id,
  variant,
  language,
  readOnly,
  showClear,
  shouldDisableDate,
  onChange,
  onError
}: DateTimePickerProps) => {
  const [value, setValue] = useState<Date | null>(null)
  const [showRequiredError, setShowRequiredError] = useState(false)
  const autoId = useId().replace(/:/g, '')
  const inputId = id || `date-time-picker-${autoId}`
  const requiredError = !!(required && showRequiredError && !value)
  const effectiveError = error || requiredError
  const effectiveHelperText = helperText ?? (requiredError ? commonStrings.REQUIRED : undefined)
  const a11y = fieldA11yProps(inputId, { error: effectiveError, helperText: effectiveHelperText })

  useEffect(() => {
    setValue(dateTimeValue || null)
    if (dateTimeValue) {
      setShowRequiredError(false)
    }
  }, [dateTimeValue])

  const actions: PickersActionBarAction[] = ['accept', 'cancel']

  if (showClear) {
    actions.push('clear')
  }

  return (
    <LocalizationProvider adapterLocale={language === 'fr' ? fr : language === 'es' ? es : enUS} dateAdapter={AdapterDateFns}>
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
        shouldDisableDate={shouldDisableDate}
        timeSteps={{ hours: 1, minutes: 5 }}
        desktopModeMediaQuery="@media (min-width: 601px)"
        slotProps={{
          textField: {
            id: inputId,
            variant: variant || 'standard',
            required,
            error: effectiveError,
            helperText: effectiveHelperText,
            slotProps: {
              formHelperText: { id: effectiveHelperText ? a11y.helperId : undefined },
              htmlInput: {
                ...a11y.inputProps,
                onInvalid: (e: React.InvalidEvent<HTMLInputElement>) => {
                  e.preventDefault()
                  if (required) {
                    setShowRequiredError(true)
                  }
                },
              },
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
