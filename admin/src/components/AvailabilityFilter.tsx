import React, { useState, useEffect, useRef, useId } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/cars'
import Accordion from './Accordion'
import * as helper from '@/utils/helper'

import '@/assets/css/availability-filter.css'

interface AvailabilityFilterProps {
  className?: string
  onChange?: (values: bookcarsTypes.Availablity[]) => void
}

const allTypes = [bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable]

const AvailabilityFilter = ({
  className,
  onChange
}: AvailabilityFilterProps) => {
  const [allChecked, setAllChecked] = useState(false)
  const [values, setValues] = useState<bookcarsTypes.Availablity[]>([])

  const availableRef = useRef<HTMLInputElement>(null)
  const unavailableRef = useRef<HTMLInputElement>(null)
  // R35 (gap-hunt #2): label ids so the text is a real <label>
  // for its checkbox (one tab stop: the checkbox itself). The
  // old span role=button tabIndex=0 stops had no key handler -
  // dead stops a keyboard user could focus but never activate.
  const uid = useId().replace(/:/g, '')
  const availableId = `availability-available-${uid}`
  const unavailableId = `availability-unavailable-${uid}`

  useEffect(() => {
    if (allChecked && availableRef.current && unavailableRef.current) {
      availableRef.current.checked = true
      unavailableRef.current.checked = true
    }
  }, [allChecked])

  const handleOnChange = (_values: bookcarsTypes.Availablity[]) => {
    if (onChange) {
      onChange(bookcarsHelper.clone(_values.length === 0 ? allTypes : _values))
    }
  }

  const handleAvailableChange = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if (e.currentTarget instanceof HTMLInputElement) {
      if (e.currentTarget.checked) {
        values.push(bookcarsTypes.Availablity.Available)

        if (values.length === 2) {
          setAllChecked(true)
        }
      } else {
        values.splice(
          values.findIndex((v) => v === bookcarsTypes.Availablity.Available),
          1,
        )

        if (values.length === 0) {
          setAllChecked(false)
        }
      }

      setValues(values)

      handleOnChange(values)
    } else {
      helper.error()
    }
  }


  const handleUnavailableChange = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if (e.currentTarget instanceof HTMLInputElement) {
      if (e.currentTarget.checked) {
        values.push(bookcarsTypes.Availablity.Unavailable)

        if (values.length === 2) {
          setAllChecked(true)
        }
      } else {
        values.splice(
          values.findIndex((v) => v === bookcarsTypes.Availablity.Unavailable),
          1,
        )

        if (values.length === 0) {
          setAllChecked(false)
        }
      }

      setValues(values)

      handleOnChange(values)
    } else {
      helper.error()
    }
  }


  const handleUncheckAllChange = () => {
    if (availableRef.current && unavailableRef.current) {
      if (allChecked) {
        // uncheck all
        availableRef.current.checked = false
        unavailableRef.current.checked = false

        setAllChecked(false)
        setValues([])
      } else {
        // check all
        availableRef.current.checked = true
        unavailableRef.current.checked = true

        const _values = [bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable]

        setAllChecked(true)
        setValues(_values)

        if (onChange) {
          onChange(bookcarsHelper.clone(_values))
        }
      }
    } else {
      helper.error()
    }
  }

  return (
    <Accordion title={strings.AVAILABILITY} className={`${className ? `${className} ` : ''}availability-filter`}>
      <div className="filter-elements">
        <div className="filter-element">
          <input id={availableId} ref={availableRef} type="checkbox" className="availability-checkbox" onChange={handleAvailableChange} />
          <label htmlFor={availableId}>{strings.AVAILABLE}</label>
        </div>
        <div className="filter-element">
          <input id={unavailableId} ref={unavailableRef} type="checkbox" className="availability-checkbox" onChange={handleUnavailableChange} />
          <label htmlFor={unavailableId}>{strings.UNAVAILABLE}</label>
        </div>
        <div className="filter-actions">
          <button type="button" onClick={handleUncheckAllChange} className="uncheckall">
            {allChecked ? commonStrings.UNCHECK_ALL : commonStrings.CHECK_ALL}
          </button>
        </div>
      </div>
    </Accordion>
  )
}

export default AvailabilityFilter
