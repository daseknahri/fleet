/**
 * R26 (R25 residual #5, mail half) - bounded-concurrency fan-out
 * for recipient notifications.
 *
 * The approval / staff / reminder / Stripe-dispute fan-outs each
 * awaited recipients sequentially inside the domain request, so a
 * dead SMTP server (30s socket timeout in mailHelper) stalled the
 * request ~30s x recipients and invited operator retry /
 * double-submit. This pool runs at most `concurrency` recipient
 * workers at once: the stall becomes ~30s x ceil(n / cap), the
 * SMTP server and the DB never see an unbounded burst, and one
 * recipient's failure is isolated (allSettled semantics, results
 * in input order) - the per-recipient in-app + email pairing and
 * the recipient sets themselves are unchanged at every call site.
 */

export const NOTIFY_POOL_CONCURRENCY = 5

export const runWithBoundedConcurrency = async <T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> => {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  if (items.length === 0) {
    return results
  }
  const cap = Number.isFinite(concurrency)
    ? Math.min(items.length, Math.max(1, Math.floor(concurrency)))
    : Math.min(items.length, NOTIFY_POOL_CONCURRENCY)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index], index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: cap }, () => lane()))
  return results
}

/** Recipient fan-out at the house cap; never throws. */
export const notifyRecipients = async <T>(
  recipients: readonly T[],
  worker: (recipient: T, index: number) => Promise<void>,
): Promise<Array<PromiseSettledResult<void>>> => (
  runWithBoundedConcurrency(recipients, NOTIFY_POOL_CONCURRENCY, worker)
)
