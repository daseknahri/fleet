import axiosInstance from './axiosInstance'

export interface PublicPricing {
  monthlyAmount: number
  setupAmount: number
  currency: string
  trialDays: number
  graceDays: number
  priceRuled: boolean
  contactEmail: string
  brandName: string
  collection: string
  onlinePayment: boolean
}

export const getPricing = (): Promise<PublicPricing> =>
  axiosInstance.get('/api/commercial/pricing').then((res) => res.data)
