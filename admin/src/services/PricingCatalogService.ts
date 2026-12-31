import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

/** R36 money growth — promo codes + extras catalogue (admin). */
export const listPromos = (supplier?: string): Promise<bookcarsTypes.PromoCode[]> => axiosInstance
  .get('/api/pricing/promos', { withCredentials: true, params: supplier ? { supplier } : undefined })
  .then((res) => res.data)

export const createPromo = (data: Record<string, unknown>): Promise<bookcarsTypes.PromoCode> => axiosInstance
  .post('/api/pricing/promos', data, { withCredentials: true })
  .then((res) => res.data)

export const updatePromo = (id: string, data: Record<string, unknown>): Promise<bookcarsTypes.PromoCode> => axiosInstance
  .put(`/api/pricing/promos/${encodeURIComponent(id)}`, data, { withCredentials: true })
  .then((res) => res.data)

export const deletePromo = (id: string): Promise<number> => axiosInstance
  .delete(`/api/pricing/promos/${encodeURIComponent(id)}`, { withCredentials: true })
  .then((res) => res.status)

export const listExtras = (supplier?: string, activeOnly = false): Promise<bookcarsTypes.RentalExtra[]> => axiosInstance
  .get('/api/pricing/extras', {
    withCredentials: true,
    params: { ...(supplier ? { supplier } : {}), ...(activeOnly ? { active: 'true' } : {}) },
  })
  .then((res) => res.data)

export const createExtra = (data: Record<string, unknown>): Promise<bookcarsTypes.RentalExtra> => axiosInstance
  .post('/api/pricing/extras', data, { withCredentials: true })
  .then((res) => res.data)

export const updateExtra = (id: string, data: Record<string, unknown>): Promise<bookcarsTypes.RentalExtra> => axiosInstance
  .put(`/api/pricing/extras/${encodeURIComponent(id)}`, data, { withCredentials: true })
  .then((res) => res.data)

export const deleteExtra = (id: string): Promise<number> => axiosInstance
  .delete(`/api/pricing/extras/${encodeURIComponent(id)}`, { withCredentials: true })
  .then((res) => res.status)
