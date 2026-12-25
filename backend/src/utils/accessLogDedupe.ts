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
