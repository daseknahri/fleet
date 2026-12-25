// Opfix27 C (opfix26 C residual) - the Notifications delivery-
// problems section fetched EVERY failed/queued/sending delivery
// (three unpaginated list calls) and displayed 20. The list endpoint
// now accepts a comma status list (status=failed,queued,sending)
// together with the existing page/size pagination, so the section
// fetches one bounded page (latest 20) plus the exact total.
// Single-status callers (Reminders log) keep working unchanged.

export const DELIVERY_STATUSES = ['queued', 'sending', 'sent', 'failed'] as const

/** Statuses that mean the recipient has NOT received the send. */
export const DELIVERY_PROBLEM_STATUSES = ['failed', 'queued', 'sending'] as const

/**
 * Parse ?status= : undefined = no filter; a single status or a
 * comma list of known statuses (deduped, order kept); anything
 * else (empty, empty token, unknown status, non-string) = null,
 * which the controller answers 400 - never a silent unfiltered log.
 */
export const parseDeliveryStatusFilter = (value: unknown): string[] | null | undefined => {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const statuses: string[] = []
  for (const token of value.split(',')) {
    const status = token.trim()
    if (!(DELIVERY_STATUSES as readonly string[]).includes(status)) {
      return null
    }
    if (!statuses.includes(status)) {
      statuses.push(status)
    }
  }
  return statuses.length > 0 ? statuses : null
}

/** Mongo query value for the parsed statuses (scalar stays scalar). */
export const deliveryStatusQuery = (
  statuses: string[],
): string | { $in: string[] } => (statuses.length === 1 ? statuses[0] : { $in: statuses })
