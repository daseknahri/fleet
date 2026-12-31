import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

/**
 * R36 money growth — public pricing doors. The client sends a
 * promo code and extra ids/quantities only; every amount in the
 * quote comes back computed server-side.
 */
export interface PricingQuote {
  currency: string
  days: number
  seasonal: boolean
  lines: bookcarsTypes.PricingLine[]
  grossTotal: number
  extrasTotal: number
  promoDiscount: number
  promoCode: string | null
  promoError: string | null
  extrasError: string | null
  total: number
  availability: Array<{ extraId: string, availableQuantity: number | null }>
}

export const getPublicExtras = (carId: string): Promise<bookcarsTypes.RentalExtra[]> => axiosInstance
  .get('/api/pricing/public-extras', { params: { carId } })
  .then((res) => res.data)

export const quote = (data: {
  carId: string
  from: Date
  to: Date
  pickupLocation?: string
  dropOffLocation?: string
  options?: bookcarsTypes.CarOptions
  promoCode?: string
  extraSelections?: bookcarsTypes.ExtraSelection[]
}): Promise<PricingQuote> => axiosInstance
  .post('/api/pricing/quote', data)
  .then((res) => res.data)
