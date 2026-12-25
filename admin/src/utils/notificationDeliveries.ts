import * as bookcarsTypes from ':bookcars-types'

// Opfix26 C (opfix25 B residual) - failed/queued deliveries were only
// visible in the Reminders delivery log. The Notifications page now
// surfaces the sends that have NOT reached the recipient, with their
// real status: queued/sending is not sent, failed carries its error.
export const deliveryNeedsAttention = (
  status: bookcarsTypes.NotificationDeliveryStatus,
): boolean => status === 'failed' || status === 'queued' || status === 'sending'

/** Merge per-status fetches: dedupe by id, newest first. */
export const mergeDeliveryProblems = (
  groups: bookcarsTypes.NotificationDelivery[][],
): bookcarsTypes.NotificationDelivery[] => {
  const byId = new Map<string, bookcarsTypes.NotificationDelivery>()
  for (const group of groups) {
    for (const row of group || []) {
      if (row._id && deliveryNeedsAttention(row.status) && !byId.has(row._id)) {
        byId.set(row._id, row)
      }
    }
  }
  return [...byId.values()].sort((a, b) => (
    new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  ))
}

/** Display name for a populated supplier/recipient, never a raw id. */
export const deliveryPartyName = (
  party: string | bookcarsTypes.User | undefined,
): string => {
  if (!party || typeof party === 'string') {
    return ''
  }
  return party.companyName || party.fullName || party.email || ''
}
