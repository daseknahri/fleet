import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'
import * as UserService from './UserService'

export interface FrontendFleetSummary {
  totalCars: number
  unlimitedCars: number
  allUnlimitedMileage: boolean
  minMileage: number | null
}

/**
 * Get the live fleet summary for the homepage claims (UX-02 / UX-04):
 * total bookable cars, how many are unlimited-mileage, and the smallest
 * limited allowance. Public, no auth — aggregate counts only.
 *
 * @returns {Promise<FrontendFleetSummary>}
 */
export const getFrontendFleetSummary = (): Promise<FrontendFleetSummary> =>
  axiosInstance
    .get(
      '/api/frontend-fleet-summary',
    )
    .then((res) => res.data)

/**
 * Get cars.
 *
 * @param {bookcarsTypes.GetCarsPayload} data
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.Car>>}
 */
export const getCars = (data: bookcarsTypes.GetCarsPayload, page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.Car>> =>
  axiosInstance
    .post(
      `/api/frontend-cars/${page}/${size}`,
      data
    ).then((res) => res.data)

/**
 * Get a Car by ID.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.Car>}
 */
export const getCar = (id: string): Promise<bookcarsTypes.Car> =>
  axiosInstance
    .get(
      `/api/car/${encodeURIComponent(id)}/${UserService.getLanguage()}`
    )
    .then((res) => res.data)

/**
 * Get a Car's upcoming reserved periods (bookings that hold the car).
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.CarReservedPeriod[]>}
 */
export const getReservedPeriods = (id: string): Promise<bookcarsTypes.CarReservedPeriod[]> =>
  axiosInstance
    .get(`/api/car/${encodeURIComponent(id)}/reserved-periods`)
    .then((res) => res.data.periods)

/**
 * Get cars by agency and location.
 *
 * @param {string} keyword
 * @param {bookcarsTypes.GetBookingCarsPayload} data
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Car[]>}
 */
export const getBookingCars = (keyword: string, data: bookcarsTypes.GetBookingCarsPayload, page: number, size: number): Promise<bookcarsTypes.Car[]> =>
  axiosInstance
    .post(
      `/api/booking-cars/${page}/${size}/?s=${encodeURIComponent(keyword)}`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)
