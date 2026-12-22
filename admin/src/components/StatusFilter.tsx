import React, { useMemo, useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'
import * as helper from '@/utils/helper'
import Accordion from '@/components/Accordion'
import BookingStatus from './BookingStatus'

import '@/assets/css/status-filter.css'

interface StatusFilterProps {
  className?: string
  collapse?: boolean
  onChange?: (value: bookcarsTypes.BookingStatus[]) => void
  // Statuses checked on first render, in stored vocabulary (PaidInFull
  // maps onto the displayed Paid box). Empty/absent = every displayed
  // status checked (the bookings-list default).
  initialStatuses?: bookcarsTypes.BookingStatus[]
  // Calendar only: offer a Void checkbox too (it had none, so Void
  // bookings were unshowable there).
  includeVoid?: boolean
  // Bookings list treats "nothing checked" as "all" (URL param absent).
  // The calendar passes false: unchecking everything shows nothing,
  // never silently resurrects Cancelled/Void.
  emptyMeansAll?: boolean
}

// Calendar heavy fix 21 Dec 2026 (P1-2): controlled checkboxes,
// immutable updates, allChecked derived from the actual checked set
// (initial live-status set no longer reads as "all checked" just
// because both lists had length 5), and every path — including
// uncheck-all — notifies onChange.
const StatusFilter = ({
  className,
  collapse,
  onChange,
  initialStatuses,
  includeVoid,
  emptyMeansAll = true,
}: StatusFilterProps) => {
  const statuses = useMemo(() => {
    const base = helper.getBookingStatuses()
    return includeVoid
      ? [...base, { value: bookcarsTypes.BookingStatus.Void, label: commonStrings.BOOKING_STATUS_VOID }]
      : base
  }, [includeVoid])
  const allStatuses = useMemo(() => statuses.map((status) => status.value), [statuses])

  const [checkedStatuses, setCheckedStatuses] = useState<bookcarsTypes.BookingStatus[]>(() => {
    if (!initialStatuses || initialStatuses.length === 0) {
return [...allStatuses]
}
    return allStatuses.filter((value) => (
      initialStatuses.includes(value)
      || (value === bookcarsTypes.BookingStatus.Paid
        && initialStatuses.includes(bookcarsTypes.BookingStatus.PaidInFull))
    ))
  })

  const allChecked = checkedStatuses.length === allStatuses.length

  const apply = (next: bookcarsTypes.BookingStatus[]) => {
    setCheckedStatuses(next)
    if (onChange) {
      onChange(next.length === 0 && emptyMeansAll
        ? helper.expandBookingStatuses(allStatuses)
        : helper.expandBookingStatuses(next))
    }
  }

  const toggle = (status: bookcarsTypes.BookingStatus) => {
    apply(checkedStatuses.includes(status)
      ? checkedStatuses.filter((s) => s !== status)
      : [...checkedStatuses, status])
  }

  return (
    (allStatuses.length > 0 && (
      <Accordion title={commonStrings.STATUS} collapse={collapse} className={`${className ? `${className} ` : ''}status-filter`}>
        <ul className="status-list">
          {statuses.map((status) => (
            <li key={status.value}>
              <input
                type="checkbox"
                className="status-checkbox"
                aria-label={status.label}
                checked={checkedStatuses.includes(status.value)}
                onChange={() => toggle(status.value)}
              />
              <BookingStatus value={status.value} onClick={() => toggle(status.value)} />
            </li>
          ))}
        </ul>
        <div className="filter-actions">
          <button
            type="button"
            className="uncheckall"
            onClick={() => apply(allChecked ? [] : [...allStatuses])}
          >
            {allChecked ? commonStrings.UNCHECK_ALL : commonStrings.CHECK_ALL}
          </button>
        </div>
      </Accordion>
    )) || <></>
  )
}

export default StatusFilter
