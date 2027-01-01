import axiosInstance from './axiosInstance'

/**
 * R36 gap-hunt #11 (2027-01-01) — agency review moderation.
 * ManageFleet-gated on the backend; hide requires a reason and the
 * review text is never editable.
 */
export interface AgencyReview {
  _id: string
  car: string
  carName: string
  bookingReference: string | null
  reviewerName: string | null
  stars: number
  text: string | null
  published: boolean
  hidden: boolean
  hiddenAt: string | null
  hiddenByName: string | null
  hiddenReason: string | null
  createdAt: string | null
}

export interface AgencyReviewsPage {
  resultData: AgencyReview[]
  pageInfo: { page: number, size: number, totalRecords: number, totalPages: number }
}

export const list = (page = 1, size = 20): Promise<AgencyReviewsPage> => axiosInstance
  .get('/api/agency-reviews', { params: { page, size }, withCredentials: true })
  .then((res) => res.data)

export const hide = (id: string, reason: string): Promise<AgencyReview> => axiosInstance
  .post(`/api/agency-reviews/${encodeURIComponent(id)}/hide`, { reason }, { withCredentials: true })
  .then((res) => res.data)

export const unhide = (id: string): Promise<AgencyReview> => axiosInstance
  .post(`/api/agency-reviews/${encodeURIComponent(id)}/unhide`, {}, { withCredentials: true })
  .then((res) => res.data)
