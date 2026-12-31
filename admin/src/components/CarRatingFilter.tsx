import React, { useEffect, useId, useRef } from 'react'
import { Rating } from '@mui/material'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/car-rating-filter'
import Accordion from './Accordion'

import '@/assets/css/car-rating-filter.css'

interface CarRatingFilterProps {
  className?: string
  collapse?: boolean
  onChange?: (value: number) => void
}

const CarRatingFilter = ({
  className,
  collapse,
  onChange
}: CarRatingFilterProps) => {
  const rating1Ref = useRef<HTMLInputElement>(null)
  const rating2Ref = useRef<HTMLInputElement>(null)
  const rating3Ref = useRef<HTMLInputElement>(null)
  const rating4Ref = useRef<HTMLInputElement>(null)
  const ratingAnyRef = useRef<HTMLInputElement>(null)
  // R35 (gap-hunt #2): one named radio group (arrow keys move
  // between options, one tab stop for the group) with real
  // <label> association instead of presentation-span click
  // targets. Ids are instance-unique via useId.
  const uid = useId().replace(/:/g, '')
  const groupName = `car-rating-filter-${uid}`
  const ratingId = (value: string) => `car-rating-${value}-${uid}`

  useEffect(() => {
    if (ratingAnyRef.current) {
      ratingAnyRef.current.checked = true
    }
  }, [])

  const handleOnChange = (_value: number) => {
    if (onChange) {
      onChange(_value)
    }
  }

  const handleCheckRating1Change = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if ('checked' in e.currentTarget && e.currentTarget.checked) {
      if (rating2Ref.current) {
        rating2Ref.current.checked = false
      }
      if (rating3Ref.current) {
        rating3Ref.current.checked = false
      }
      if (rating4Ref.current) {
        rating4Ref.current.checked = false
      }
      if (ratingAnyRef.current) {
        ratingAnyRef.current.checked = false
      }

      handleOnChange(1)
    }
  }


  const handleCheckRating2Change = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if ('checked' in e.currentTarget && e.currentTarget.checked) {
      if (rating1Ref.current) {
        rating1Ref.current.checked = false
      }
      if (rating3Ref.current) {
        rating3Ref.current.checked = false
      }
      if (rating4Ref.current) {
        rating4Ref.current.checked = false
      }
      if (ratingAnyRef.current) {
        ratingAnyRef.current.checked = false
      }

      handleOnChange(2)
    }
  }


  const handleCheckRating3Change = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if ('checked' in e.currentTarget && e.currentTarget.checked) {
      if (rating1Ref.current) {
        rating1Ref.current.checked = false
      }
      if (rating2Ref.current) {
        rating2Ref.current.checked = false
      }
      if (rating4Ref.current) {
        rating4Ref.current.checked = false
      }
      if (ratingAnyRef.current) {
        ratingAnyRef.current.checked = false
      }

      handleOnChange(3)
    }
  }


  const handleCheckRating4Change = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if ('checked' in e.currentTarget && e.currentTarget.checked) {
      if (rating1Ref.current) {
        rating1Ref.current.checked = false
      }
      if (rating2Ref.current) {
        rating2Ref.current.checked = false
      }
      if (rating3Ref.current) {
        rating3Ref.current.checked = false
      }
      if (ratingAnyRef.current) {
        ratingAnyRef.current.checked = false
      }

      handleOnChange(4)
    }
  }


  const handleCheckRatingAnyChange = (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent<HTMLElement>) => {
    if ('checked' in e.currentTarget && e.currentTarget.checked) {
      if (rating1Ref.current) {
        rating1Ref.current.checked = false
      }
      if (rating2Ref.current) {
        rating2Ref.current.checked = false
      }
      if (rating3Ref.current) {
        rating3Ref.current.checked = false
      }
      if (rating4Ref.current) {
        rating4Ref.current.checked = false
      }

      handleOnChange(-1)
    }
  }


  return (
    <Accordion title={strings.RATING} collapse={collapse} className={`${className ? `${className} ` : ''}rating-filter`}>
      <div className="filter-elements">
        <div className="filter-element">
          <input id={ratingId('1')} name={groupName} ref={rating1Ref} type="radio" className="rating-checkbox" onChange={handleCheckRating1Change} />
          <label htmlFor={ratingId('1')} className="ratings">
            <Rating value={1} className="rating" readOnly />

          <span className="rating-text">{strings.RATING_1}</span>
          </label>
        </div>
        <div className="filter-element">
          <input id={ratingId('2')} name={groupName} ref={rating2Ref} type="radio" className="rating-checkbox" onChange={handleCheckRating2Change} />
          <label htmlFor={ratingId('2')} className="ratings">
            <Rating value={2} className="rating" readOnly />

          <span className="rating-text">{strings.RATING_2}</span>
          </label>
        </div>
        <div className="filter-element">
          <input id={ratingId('3')} name={groupName} ref={rating3Ref} type="radio" className="rating-checkbox" onChange={handleCheckRating3Change} />
          <label htmlFor={ratingId('3')} className="ratings">
            <Rating value={3} className="rating" readOnly />

          <span className="rating-text">{strings.RATING_3}</span>
          </label>
        </div>
        <div className="filter-element">
          <input id={ratingId('4')} name={groupName} ref={rating4Ref} type="radio" className="rating-checkbox" onChange={handleCheckRating4Change} />
          <label htmlFor={ratingId('4')} className="ratings">
            <Rating value={4} className="rating" readOnly />

          <span className="rating-text">{strings.RATING_4}</span>
          </label>
        </div>
        <div className="filter-element">
          <input id={ratingId('any')} name={groupName} ref={ratingAnyRef} type="radio" className="rating-checkbox" onChange={handleCheckRatingAnyChange} />
          <label htmlFor={ratingId('any')} className="ratings">
            {commonStrings.ANY}
          </label>
        </div>
      </div>
    </Accordion>
  )
}

export default CarRatingFilter
