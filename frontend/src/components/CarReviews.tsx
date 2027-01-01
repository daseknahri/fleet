import React, { useCallback, useEffect, useState } from 'react'
import { Button, Rating } from '@mui/material'
import * as CarService from '@/services/CarService'
import * as UserService from '@/services/UserService'
import { strings } from '@/lang/car-reviews'

import '@/assets/css/car-reviews.css'

/**
 * R36 gap-hunt #11 (2027-01-01) — public reviews under the car card.
 * Only booking-linked ratings from completed rentals publish (the
 * backend enforces it); the payload is a PII whitelist (stars, text,
 * first name, month/year, car model). Honest empty state — no fake
 * reviews, ever. The section reserves its height while loading so
 * the page does not shift when reviews arrive.
 */
const CarReviews = ({ carId }: { carId: string }) => {
  const [data, setData] = useState<CarService.CarReviewsPage | null>(null)
  const [reviews, setReviews] = useState<CarService.PublicCarReview[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)

  const load = useCallback((page: number, append: boolean) => {
    if (append) {
      setLoadingMore(true)
    } else {
      setLoading(true)
      setFailed(false)
    }
    return CarService.getCarReviews(carId, page)
      .then((result) => {
        setData(result)
        setReviews((previous) => (append ? [...previous, ...result.reviews] : result.reviews))
      })
      .catch(() => {
        if (!append) {
          setFailed(true)
        }
      })
      .finally(() => {
        setLoading(false)
        setLoadingMore(false)
      })
  }, [carId])

  useEffect(() => {
    setReviews([])
    setData(null)
    load(1, false).catch(() => {})
  }, [load])

  const language = UserService.getLanguage()
  const monthYearLabel = (monthYear: string): string => {
    const [year, month] = monthYear.split('-').map(Number)
    if (!year || !month) {
      return monthYear
    }
    try {
      return new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric' })
        .format(new Date(Date.UTC(year, month - 1, 1)))
    } catch {
      return monthYear
    }
  }

  const hasMore = !!data && data.page < data.totalPages

  return (
    <section className="car-reviews" aria-label={strings.TITLE}>
      <h2 className="car-reviews-title">{strings.TITLE}</h2>
      {loading && <p className="car-reviews-status">{strings.LOADING}</p>}
      {!loading && failed && (
        <div className="car-reviews-status">
          <p>{strings.LOAD_ERROR}</p>
          <Button type="button" variant="outlined" onClick={() => load(1, false)}>
            {strings.RETRY}
          </Button>
        </div>
      )}
      {!loading && !failed && data && data.total === 0 && (
        <p className="car-reviews-empty">{strings.NO_REVIEWS}</p>
      )}
      {!loading && !failed && data && data.total > 0 && (
        <>
          <div className="car-reviews-aggregate">
            {data.aggregate.average !== null && (
              <>
                <span className="car-reviews-average">{data.aggregate.average.toFixed(1)}</span>
                <Rating value={data.aggregate.average} precision={0.1} readOnly size="small" />
              </>
            )}
            <span className="car-reviews-count">
              {data.aggregate.count}
              {' '}
              {strings.REVIEWS_COUNT}
            </span>
          </div>
          <ul className="car-reviews-list">
            {reviews.map((review, index) => (
              // Reviews carry no public id (whitelist); position within
              // the newest-first page sequence is the stable key here.
              <li key={`${review.monthYear}-${index}`} className="car-review">
                <div className="car-review-head">
                  <Rating value={review.stars} readOnly size="small" />
                  <span className="car-review-verified">{strings.VERIFIED_RENTAL}</span>
                </div>
                {review.text && <p className="car-review-text">{review.text}</p>}
                <p className="car-review-meta">
                  {review.reviewerFirstName ? `${review.reviewerFirstName} — ` : ''}
                  {monthYearLabel(review.monthYear)}
                  {review.carModel ? ` · ${review.carModel}` : ''}
                </p>
              </li>
            ))}
          </ul>
          {hasMore && (
            <Button
              type="button"
              variant="outlined"
              disabled={loadingMore}
              onClick={() => load((data?.page || 1) + 1, true)}
            >
              {strings.LOAD_MORE}
            </Button>
          )}
        </>
      )}
    </section>
  )
}

export default CarReviews
