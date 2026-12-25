// Opfix26 C (operator gap 15) - dashboard polling (whatsapp-queue,
// pending-refunds, ...) wrote an identical admin-access audit row
// every few seconds, burying real cross-agency access. Identical
// GET reads by the same actor/agency/action/path inside the window
// are logged once; writes are always logged, and a read after the
// window logs again, so the audit still proves who read what, when.
export const ACCESS_LOG_DEDUPE_WINDOW_MS = 60_000

export const accessLogDedupeKey = (
  actor: string,
  agency: string | null,
  action: string,
  method: string | undefined,
  path: string | undefined,
): string => [actor, agency || '', action, method || '', path || ''].join('|')

export const shouldLogAdminAccess = (
  method: string | undefined,
  lastLoggedAt: number | undefined,
  now: number,
  windowMs: number = ACCESS_LOG_DEDUPE_WINDOW_MS,
): boolean => {
  if (method !== 'GET') {
    return true
  }
  if (lastLoggedAt === undefined) {
    return true
  }
  return now - lastLoggedAt >= windowMs
}

// Opfix27 C (opfix26 C residuals) - two bounds on the write dedupe:
//   1. A claimed slot used to suppress the whole minute even when
//      the audit insert then FAILED, silently losing that access
//      from the log. claim() now returns the claim timestamp and
//      release(key, claimedAt) frees the slot on insert failure -
//      but only if it is still that same claim, so a late release
//      can never erase a newer claim (which would double-log).
//   2. The map used to clear() wholesale past 5,000 keys (every
//      polling read re-logged at once); it now prunes oldest-first.
export class AccessLogDedupeStore {
  private lastLoggedAt = new Map<string, number>()

  constructor(
    private maxEntries: number = 5000,
    private windowMs: number = ACCESS_LOG_DEDUPE_WINDOW_MS,
  ) {}

  get size(): number {
    return this.lastLoggedAt.size
  }

  /** Claim the slot; returns the claim time, or null when suppressed. */
  claim(key: string, method: string | undefined, now: number = Date.now()): number | null {
    if (!shouldLogAdminAccess(method, this.lastLoggedAt.get(key), now, this.windowMs)) {
      return null
    }
    // Delete+set refreshes insertion order for oldest-first pruning.
    this.lastLoggedAt.delete(key)
    this.lastLoggedAt.set(key, now)
    while (this.lastLoggedAt.size > this.maxEntries) {
      const oldest = this.lastLoggedAt.keys().next().value as string
      this.lastLoggedAt.delete(oldest)
    }
    return now
  }

  /** Free a slot after a failed insert; no-op if a newer claim owns it. */
  release(key: string, claimedAt: number): boolean {
    if (this.lastLoggedAt.get(key) !== claimedAt) {
      return false
    }
    this.lastLoggedAt.delete(key)
    return true
  }
}

/**
 * How many rows a failed insertMany actually wrote. A partial bulk
 * insert must NOT release its dedupe slots (the written rows would
 * be logged again next poll); only a total failure (0) releases.
 */
export const bulkInsertInsertedCount = (err: unknown): number => {
  const e = err as {
    insertedCount?: unknown
    result?: { insertedCount?: unknown }
    insertedDocs?: unknown[]
  } | null
  if (!e || typeof e !== 'object') {
    return 0
  }
  if (typeof e.insertedCount === 'number') {
    return e.insertedCount
  }
  if (typeof e.result?.insertedCount === 'number') {
    return e.result.insertedCount
  }
  if (Array.isArray(e.insertedDocs)) {
    return e.insertedDocs.length
  }
  return 0
}

export interface AccessLogRowKeyInput {
  actor: { _id: unknown } | string | null | undefined
  agency: { _id: unknown } | string | null | undefined
  action: string
  method?: string | null
  path?: string | null
}

const partyKeyId = (party: AccessLogRowKeyInput['actor']): string => (
  !party ? '' : typeof party === 'string' ? party : String(party._id ?? '')
)

/**
 * Identity of an audit row for repeat-collapse purposes - the SAME
 * format the admin UI builds (admin accessLogLabels.accessLogRowKey),
 * so the server can hand the page its boundary neighbours' keys and
 * a repeat group split across the page boundary can be labelled as
 * continuing instead of pretending to be two separate groups.
 */
export const accessLogRowKey = (row: AccessLogRowKeyInput): string => [
  partyKeyId(row.actor), partyKeyId(row.agency), row.action, row.method || '', row.path || '',
].join('|')
