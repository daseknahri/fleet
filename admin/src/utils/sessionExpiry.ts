/**
 * Harden 26 Dec 2026 - session expiry on an ordinary action.
 *
 * UserContext revalidates on navigation and wipes the session on
 * 401/403, but a 401 mid-action (expired token while a dialog is
 * open) only toasted the server text and stranded the operator on
 * a dead session. The axios interceptor uses this predicate: a 401
 * with a stored user, outside the sign-in flow itself, ends the
 * session and lands on /sign-in. Network errors and 5xx never
 * reach here (status is undefined / not 401), preserving the
 * deliberate keep-session-through-a-blip rule. 403 is NOT included:
 * a permission refusal is not a dead session.
 */
export const shouldEndSessionOn401 = (
  status: number | undefined,
  url: string | undefined,
  pathname: string,
  hasStoredUser: boolean,
): boolean => {
  if (status !== 401 || !hasStoredUser) {
    return false
  }
  if (pathname === '/sign-in' || pathname === '/forgot-password' || pathname === '/reset-password' || pathname === '/activate') {
    return false
  }
  const path = url || ''
  return !/sign-in|sign-out|validate-access-token|activate|reset-password|forgot-password/.test(path)
}
