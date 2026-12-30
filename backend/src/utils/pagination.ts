import { Request } from 'express'
import * as bookcarsTypes from ':bookcars-types'

// F6 / W3 X-1 — server-side pagination for the finance list endpoints
// (payments, invoices, expenses, cash sessions/movements), following the
// existing `page`/`size` convention (booking/car/location lists use
// path params; these GET lists use query params).
//
// R31 (gap-hunt #5): the migration is done — every finance list is
// always one bounded page {rows,total,page,size} (the fines shape).
// - No `page`/`size` query param: `null` here, and the controller
//   defaults it to page 1 x DEFAULT_PAGE_SIZE. The legacy full-array
//   response is gone; admin callers that need the whole operational
//   set walk the bounded pages (listAll), so no row silently vanishes.
// - Either param present: `{ page, size }` — page defaults to 1, size
//   defaults to DEFAULT_PAGE_SIZE, size is capped at MAX_PAGE_SIZE.
// - Invalid values: `{ error }` — the controller answers 400 with the
//   message (never a silent clamp: a caller asking for page 0 or size
//   5000 must know it was refused).

export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 100
// R22 — strict page/size parsing + caps (caller audit in the R22
// record). `parseInt` accepted '1abc' as 1 and '1.5' as 1, and most
// path-param lists had no size cap at all (size=100000 returned 200).
// A page/size is now decimal digits only, page 1..MAX_PAGE, size
// 1..the endpoint cap (legit caller maximum + headroom; bookings
// keep 10000 for the vehicle scheduler).
export const MAX_PAGE = 100000

export const parseStrictInt = (raw: unknown): number | null => {
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
    return null
  }
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

// NaN on invalid, so existing `Number.isInteger(page)` guards keep
// working unchanged at every list site.
export const strictPage = (raw: unknown): number => {
  const page = parseStrictInt(raw)
  return page !== null && page >= 1 && page <= MAX_PAGE ? page : Number.NaN
}

export const strictSize = (raw: unknown, maxSize: number): number => {
  const size = parseStrictInt(raw)
  return size !== null && size >= 1 && size <= maxSize ? size : Number.NaN
}

export type ParsedPagination = { pagination: { page: number, size: number } | null } | { error: string }

export const parsePagination = (req: Request): ParsedPagination => {
  const rawPage = req.query.page
  const rawSize = req.query.size
  if (rawPage === undefined && rawSize === undefined) {
    return { pagination: null }
  }
  const page = rawPage === undefined ? 1 : strictPage(rawPage)
  const size = rawSize === undefined ? DEFAULT_PAGE_SIZE : strictSize(rawSize, MAX_PAGE_SIZE)
  if (!Number.isInteger(page) || !Number.isInteger(size)) {
    return { error: 'Invalid page or size' }
  }
  return { pagination: { page, size } }
}

export const pagedResponse = <T>(rows: T[], total: number, pagination: { page: number, size: number }): bookcarsTypes.PagedResult<T> => ({
  rows,
  total,
  page: pagination.page,
  size: pagination.size,
})

export const paginationSkip = (pagination: { page: number, size: number }) => (pagination.page - 1) * pagination.size
