// Extract a truthful message for ConfirmActionDialog.
// Client-side validation throws plain Error(localizedMessage) with no
// HTTP response; ignoring err.message made an empty odometer/fuel
// return look like a connection failure (23 Dec 2026 screenshot).
export const confirmErrorMessage = (err: unknown, fallback: string, timeoutMessage: string): string => {
  const e = err as { code?: string; message?: unknown; response?: { data?: unknown }; request?: unknown; isAxiosError?: boolean } | null
  if (e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT') return timeoutMessage
  const data = e?.response?.data
  if (typeof data === 'string' && data.trim()) return data.trim()
  if (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string' && (data as { message: string }).message.trim()) {
    return (data as { message: string }).message.trim()
  }
  // Plain localized validation error: no HTTP response/request, not axios.
  if (!e?.response && !e?.request && !e?.isAxiosError && typeof e?.message === 'string' && e.message.trim()) {
    return e.message.trim()
  }
  return fallback
}
