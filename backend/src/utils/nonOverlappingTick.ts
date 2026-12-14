/**
 * R13-ROB-08 - run a periodic tick at most once at a time.
 *
 * The checkout sweeper (15-minute tick) and the reminder scheduler
 * (60-second tick) both used a bare `setInterval` with no overlap
 * guard: if one tick outlasted its interval (a slow provider call,
 * a stalled database), the next tick started a second concurrent run
 * and both could reconcile / fire the same work. The per-booking
 * idempotency keys and the ReminderFiring claim index remain the
 * second line of defence, but overlapping runs are still wasted work
 * and a source of races.
 *
 * The wrapper skips a tick while one is running (calling `onSkip`
 * so the skip is observable in the logs) and always releases the
 * guard, even when the run throws. It never swallows the run's
 * result: the returned promise resolves / rejects exactly as the
 * wrapped run does.
 */
export type TickFn = () => Promise<unknown>

export const createNonOverlappingTick = (run: TickFn, onSkip?: () => void): TickFn => {
  let running = false
  return async (): Promise<unknown> => {
    if (running) {
      onSkip?.()
      return undefined
    }
    running = true
    try {
      return await run()
    } finally {
      running = false
    }
  }
}
