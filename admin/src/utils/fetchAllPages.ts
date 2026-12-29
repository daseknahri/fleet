import * as bookcarsTypes from ':bookcars-types'

/*
 * R14 perf/list (29 Dec 2026, R12 gap-hunt #10) - server pagination
 * for the row queues. The dashboard (and the Payments/Invoices
 * booking pickers) used to fetch page 1 at size 1,000 only: an
 * agency past 1,000 bookings silently lost queue rows (upcoming /
 * active / departures / returns / awaiting / payment deadlines all
 * derive from that one page), with only a partial-data chip as the
 * warning. Money/counts were already exact (dashboard summary
 * aggregate); the rows were not.
 *
 * This walks the existing page/size list endpoints until the
 * server-reported totalRecords is exhausted, so the queues see
 * every row while each request stays bounded at one page. Pages
 * are fetched sequentially (the VPS is 2 CPU; a parallel burst of
 * 1,000-row aggregations is exactly what we must not do) and rows
 * are de-duplicated by _id, because a booking created between two
 * page fetches shifts the createdAt-desc window by one.
 *
 * Safety ceiling: FETCH_ALL_MAX_PAGES pages (20,000 rows at the
 * default page size). Past it the result is honestly partial=true
 * instead of an unbounded fetch; the dashboard partial chip then
 * tells the truth. Below the ceiling partial is false - including
 * at exactly 1,000 rows, which the old `rows.length >= PAGE_SIZE`
 * check flagged as partial even when nothing was missing.
 */

export const FETCH_ALL_PAGE_SIZE = 1000
export const FETCH_ALL_MAX_PAGES = 20

export interface FetchAllPagesResult<T> {
  rows: T[]
  /** Server-reported totalRecords (falls back to rows fetched). */
  total: number
  /** True only when rows are known missing (ceiling / short read). */
  partial: boolean
  pages: number
}

const totalOf = <T,>(result: bookcarsTypes.Result<T>): number | null => {
  const info = result?.[0]?.pageInfo as unknown as
    | { totalRecords?: number }
    | { totalRecords?: number }[]
    | undefined
  const total = Array.isArray(info) ? info[0]?.totalRecords : info?.totalRecords
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null
}

export const fetchAllPages = async <T extends { _id?: string }>(
  fetchPage: (page: number, size: number) => Promise<bookcarsTypes.Result<T>>,
  pageSize: number = FETCH_ALL_PAGE_SIZE,
  maxPages: number = FETCH_ALL_MAX_PAGES,
): Promise<FetchAllPagesResult<T>> => {
  const rows: T[] = []
  const seen = new Set<string>()
  let total: number | null = null
  let pages = 0

  for (let page = 1; page <= maxPages; page += 1) {
    // Sequential on purpose (see header): one bounded aggregation
    // at a time against the small VPS.
    // eslint-disable-next-line no-await-in-loop
    const result = await fetchPage(page, pageSize)
    pages = page
    const pageRows = result?.[0]?.resultData || []
    const reported = totalOf(result)
    if (reported !== null) {
      total = reported
    }
    for (const row of pageRows) {
      const id = row._id ? String(row._id) : ''
      if (id && seen.has(id)) {
        continue
      }
      if (id) {
        seen.add(id)
      }
      rows.push(row)
    }
    if (pageRows.length === 0) {
      break
    }
    if (total !== null && rows.length >= total) {
      break
    }
    // No trustworthy total and a short page: that was the last page.
    if (total === null && pageRows.length < pageSize) {
      break
    }
  }

  const knownTotal = total ?? rows.length
  return {
    rows,
    total: knownTotal,
    partial: knownTotal > rows.length,
    pages,
  }
}
