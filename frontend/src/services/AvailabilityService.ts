import axiosInstance from './axiosInstance'
import * as UserService from './UserService'

export interface WaitlistPayload {
  supplier?: string
  car?: string
  carType?: string
  contactType: 'email' | 'whatsapp'
  contact: string
  from: Date
  to: Date
  consent: boolean
}

/** R36 (gap-hunt #3): consented notify-me opt-in (public, rate-limited). */
export const createWaitlistEntry = (data: WaitlistPayload): Promise<{ _id: string, status: string }> =>
  axiosInstance
    .post('/api/waitlist', { ...data, locale: UserService.getLanguage() })
    .then((res) => res.data)

/** R36 (gap-hunt #3): optional abandoned-checkout reminder capture. */
export const createCheckoutReminder = (data: WaitlistPayload): Promise<{ _id: string, status: string }> =>
  axiosInstance
    .post('/api/checkout-reminder', { ...data, locale: UserService.getLanguage() })
    .then((res) => res.data)
