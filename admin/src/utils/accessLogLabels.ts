// Opfix26 C (operator gap 15) - the admin access log repeated the
// same polling rows seconds apart (whatsapp-queue / pending-refunds),
// showed raw API paths, and labelled every no-selector agency read
// "Platform-wide". These helpers collapse consecutive repeats for
// display (the audit rows themselves are untouched) and give known
// paths human labels; unknown paths humanize instead of leaking raw.

export interface AccessLogRowLike {
  _id: string
  actor: { _id: string, fullName?: string, email?: string } | string
  agency: { _id: string, fullName?: string, email?: string } | string | null
  action: string
  method?: string
  path?: string
  createdAt: string
}

export interface CollapsedAccessLogRow extends AccessLogRowLike {
  repeats: number
  firstAt: string
}

const partyId = (party: AccessLogRowLike['actor'] | AccessLogRowLike['agency']): string => (
  !party ? '' : typeof party === 'string' ? party : party._id
)

/** Repeat-collapse identity - same format as the backend key
 * (accessLogDedupe.accessLogRowKey) so server boundary keys compare
 * equal to page rows. */
export const accessLogRowKey = (row: AccessLogRowLike): string => [
  partyId(row.actor), partyId(row.agency), row.action, row.method || '', row.path || '',
].join('|')

/**
 * Collapse CONSECUTIVE identical rows (newest-first input) into one
 * row with a repeat count and the oldest repeat's time. Non-adjacent
 * repeats stay separate - the log's order is part of the truth.
 */
export const collapseAccessLogRows = (rows: AccessLogRowLike[]): CollapsedAccessLogRow[] => {
  const collapsed: CollapsedAccessLogRow[] = []
  for (const row of rows) {
    const last = collapsed[collapsed.length - 1]
    if (last && accessLogRowKey(last) === accessLogRowKey(row)) {
      last.repeats += 1
      last.firstAt = row.createdAt
    } else {
      collapsed.push({ ...row, repeats: 1, firstAt: row.createdAt })
    }
  }
  return collapsed
}

const KNOWN_LABELS: Record<string, string> = {
  '/api/rental-payments/whatsapp-queue': 'LABEL_WHATSAPP_QUEUE',
  '/api/rental-payments/pending-refunds': 'LABEL_PENDING_REFUNDS',
  '/api/rental-payments/overdue': 'LABEL_OVERDUE_PAYMENTS',
  '/api/approvals': 'LABEL_APPROVALS',
  '/api/notification-deliveries': 'LABEL_DELIVERY_LOG',
}

/** Lang key for a known polling path, or null to humanize the path. */
export const accessLogLabelKey = (path?: string): string | null => (
  (path && KNOWN_LABELS[path]) || null
)

const OBJECT_ID = /^[0-9a-f]{24}$/i

/** '/api/rental-payments/whatsapp-queue' -> 'rental payments / whatsapp queue' */
export const humanizeAccessPath = (path?: string): string => {
  if (!path) {
    return ''
  }
  return path
    .replace(/^\/api\//, '')
    .split('/')
    .filter(Boolean)
    .map((segment) => (OBJECT_ID.test(segment) || /^\d+$/.test(segment)
      ? ':id'
      : segment.replace(/[-_]/g, ' ')))
    .join(' / ')
}

/** 'agency:readPayments' -> 'Read payments' */
export const humanizeAccessAction = (action: string): string => {
  const tail = action.includes(':') ? action.split(':').slice(1).join(':') : action
  const words = tail
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_+]/g, ' ')
    .trim()
    .toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action
}

export interface AccessLogBoundary {
  /** Collapse key of the row immediately before this page, or null. */
  prevKey: string | null
  /** Collapse key of the row immediately after this page, or null. */
  nextKey: string | null
}

/**
 * Opfix27 C - collapse is per fetched page, so a repeat group split
 * by the page boundary used to show as two separate groups with
 * partial counts. The server now sends the boundary neighbours'
 * keys; when they match the first/last collapsed group, that group
 * honestly continues on the neighbouring page (its full repeat
 * count spans both pages).
 */
export const accessLogBoundaryContinuation = (
  collapsed: CollapsedAccessLogRow[],
  boundary: AccessLogBoundary | null | undefined,
): { firstContinuesFromPrev: boolean, lastContinuesToNext: boolean } => ({
  firstContinuesFromPrev: !!boundary?.prevKey
    && collapsed.length > 0
    && accessLogRowKey(collapsed[0]) === boundary.prevKey,
  lastContinuesToNext: !!boundary?.nextKey
    && collapsed.length > 0
    && accessLogRowKey(collapsed[collapsed.length - 1]) === boundary.nextKey,
})
