import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

/**
 * F8 / W5 N3 — notification delivery log: every send attempt (in-app,
 * email, push), one row per recipient per channel, newest first.
 * The list is unpaginated (no page/size params) so the response is
 * the plain filtered array. `status` accepts a comma list
 * (e.g. 'failed,queued,sending'); use listPaged for a bounded page.
 */
export const list = (
  supplier?: string,
  filters?: { status?: string, channel?: string, templateKey?: string },
): Promise<bookcarsTypes.NotificationDelivery[]> =>
  axiosInstance
    .get(
      '/api/notification-deliveries',
      {
        withCredentials: true,
        params: { ...(supplier ? { supplier } : {}), ...(filters || {}) },
      },
    )
    .then((res) => res.data)

/**
 * Retry one delivery over its stored channel, with its stored
 * subject/body. Only queued/failed rows retry (the backend 400s a
 * row that is already sent).
 */
export const retry = (id: string): Promise<bookcarsTypes.NotificationDelivery> =>
  axiosInstance
    .post(
      `/api/notification-deliveries/${encodeURIComponent(id)}/retry`,
      {},
      { withCredentials: true },
    )
    .then((res) => res.data)

/**
 * Opfix27 C - one bounded page of the delivery log plus the exact
 * total ({ rows, total, page, size }), so the Notifications
 * delivery-problems section fetches the latest 20 problems instead
 * of every failed/queued/sending row.
 */
export const listPaged = (
  supplier: string | undefined,
  filters: { status?: string, channel?: string, templateKey?: string, page: number, size: number },
): Promise<bookcarsTypes.PagedResult<bookcarsTypes.NotificationDelivery>> =>
  axiosInstance
    .get(
      '/api/notification-deliveries',
      {
        withCredentials: true,
        params: { ...(supplier ? { supplier } : {}), ...filters },
      },
    )
    .then((res) => res.data)
