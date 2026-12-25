/**
 * Console-network resilience (25 Dec 2026).
 *
 * During a deploy cutover the API container is replaced and every
 * in-flight request fails at transport level at once
 * (ERR_CONNECTION_CLOSED in the browser, AxiosError "Network Error"
 * with code ERR_NETWORK and no response). That is not an endpoint
 * bug: unrelated endpoints fail together and recover seconds later.
 *
 * Read-only requests are safe to retry silently with a short
 * backoff, so a page opened (or a badge poll fired) during the
 * restart recovers on its own instead of showing an error toast,
 * an empty list, or an uncaught promise rejection. Mutations are
 * never retried here: a write whose response was lost may already
 * have been applied, and the caller must decide (idempotency keys
 * and the offline-mutation guard own that path). HTTP responses
 * (4xx/5xx) are real answers and are never retried either, and a
 * 30s timeout (ECONNABORTED) has already waited long enough.
 *
 * Identical copy in admin and frontend (formValidation pattern);
 * the Jest suite asserts the copies stay byte-identical.
 */

export const NETWORK_RETRY_DELAYS_MS = [2000, 5000]

interface RetryableErrorLike {
  code?: string
  message?: string
  response?: unknown
  config?: { method?: string }
}

/**
 * Delay before the next silent retry, or null when this failure
 * must surface to the caller as-is. `attempt` is the number of
 * retries already made for this request (0 = first failure).
 */
export const networkRetryDelayMs = (err: unknown, attempt: number): number | null => {
  if (!err || typeof err !== 'object') {
    return null
  }
  const error = err as RetryableErrorLike
  // A response means the server answered: never retry.
  if (error.response) {
    return null
  }
  const isNetworkError = error.code === 'ERR_NETWORK' || error.message === 'Network Error'
  if (!isNetworkError) {
    return null
  }
  const method = (error.config?.method ?? 'get').toLowerCase()
  if (method !== 'get' && method !== 'head') {
    return null
  }
  if (attempt < 0 || attempt >= NETWORK_RETRY_DELAYS_MS.length) {
    return null
  }
  return NETWORK_RETRY_DELAYS_MS[attempt]
}
