import * as env from '../config/env.config'
import Reminder from '../models/Reminder'
import ReminderFiring from '../models/ReminderFiring'
import * as logger from './logger'
import { createNonOverlappingTick } from './nonOverlappingTick'
import { runAutoReminderPass } from './autoReminders'
import { nextOccurrence } from './reminderSchedule'
import { notifyReminderFired } from './reminderNotify'
import { runSubscriptionDunning } from './subscriptionDunning'

/**
 * GA-PAR-13 — the codebase's first background-job infrastructure: an
 * in-process 60 s tick for the reminders engine.
 *
 * Placement contract: `startReminderScheduler` is called ONLY from the
 * server entrypoint (backend/src/index.ts) after the database is
 * connected — NEVER from app.ts, which the P0 suites import, so the
 * tick cannot fire during P0. Kill-switch: environment variable
 * BC_REMINDERS_SCHEDULER=off disables the scheduler entirely. The
 * timer is unref'd so it never keeps the process alive on its own.
 *
 * Exactly-once: a ReminderFiring row is CLAIMED (inserted) before any
 * notification is sent; the unique (reminder, occurrenceAt,
 * offsetHours) index makes a duplicate claim fail with E11000, which
 * is treated as "already fired — skip silently". This holds across
 * ticks and across backend restarts, and is the concurrency guard for
 * the single local backend instance (and any future second one).
 */

export const REMINDER_TICK_MS = 60_000
const MAX_OFFSET_HOURS = 720
const HOUR_MS = 60 * 60 * 1000

export const runReminderTick = async (now: Date = new Date()): Promise<void> => {
  try {
    // F8 / W5 N2 — automatic pickup / return / overdue / expiry
    // reminders + the weekly recap. The pass throttles itself to at
    // most once an hour and claims every send in the delivery log, so
    // the 60 s tick cadence cannot double-send. It never throws.
    await runAutoReminderPass(now)
    // R30 money #2 - subscription dunning (trial-ending / due-soon /
    // grace / paused / suspended) on the same 60 s tick. Before this
    // the only caller was the manual Billing button, so collection
    // warnings waited for the operator to remember. The shared util
    // claims atomically per stage per UTC day before notifying, so
    // the 60 s cadence (and a manual click racing the tick) cannot
    // double-notify; it never pauses/suspends by itself. Own
    // try/catch: a dunning failure must not block rental reminders.
    try {
      await runSubscriptionDunning({ now })
    } catch (err) {
      logger.error('[reminderScheduler] subscription dunning failed', err)
    }
    // Cheap pre-filter: an occurrence can only be due (for some offset)
    // when nextDueAt - maxOffset <= now.
    const horizon = new Date(now.getTime() + MAX_OFFSET_HOURS * HOUR_MS)
    const reminders = await Reminder.find({ active: true, nextDueAt: { $lte: horizon } })
    for (const reminder of reminders) {
      try {
        if (!reminder.nextDueAt) {
          continue
        }
        const occurrenceAt = new Date(reminder.nextDueAt)
        const offsets = [...(reminder.notifyAheadHours?.length ? reminder.notifyAheadHours : [0])]
          .sort((a, b) => b - a)
        let firedAny = false
        for (const offsetHours of offsets) {
          const fireAt = occurrenceAt.getTime() - offsetHours * HOUR_MS
          if (fireAt > now.getTime()) {
            continue
          }
          // Defence-in-depth pre-check (single-instance reality): a
          // firing row from an earlier tick means this offset already
          // fired — skip without relying on the index alone. The
          // claim insert below remains the authoritative guard.
          const alreadyFired = await ReminderFiring.exists({
            reminder: reminder._id,
            occurrenceAt,
            offsetHours,
          })
          if (alreadyFired) {
            continue
          }
          // Claim before notifying.
          let claim
          try {
            claim = await ReminderFiring.create({
              supplier: reminder.supplier,
              reminder: reminder._id,
              occurrenceAt,
              offsetHours,
              firedAt: now,
            })
          } catch (err) {
            if ((err as { code?: number })?.code === 11000) {
              continue // already fired — skip silently
            }
            throw err
          }
          firedAny = true
          const counts = await notifyReminderFired(reminder, occurrenceAt, offsetHours)
          claim.inAppCount = counts.inAppCount
          claim.emailCount = counts.emailCount
          claim.pushCount = counts.pushCount
          await claim.save()
        }

        if (firedAny) {
          reminder.lastFiredAt = now
        }

        // Advance only after the LAST offset of this occurrence (the
        // smallest offset fires last) has been claimed by anyone.
        const finalOffset = Math.min(...offsets)
        const finalClaimed = await ReminderFiring.exists({
          reminder: reminder._id,
          occurrenceAt,
          offsetHours: finalOffset,
        })
        if (finalClaimed) {
          const next = nextOccurrence(
            new Date(reminder.firstDueAt),
            { kind: reminder.recurrence?.kind, intervalDays: reminder.recurrence?.intervalDays },
            occurrenceAt,
            env.TIMEZONE || 'Africa/Casablanca',
          )
          if (next) {
            reminder.nextDueAt = next
          } else {
            // `once` (or an exhausted recurrence): deactivate.
            reminder.active = false
            reminder.nextDueAt = undefined
          }
        }
        if (firedAny || finalClaimed) {
          await reminder.save()
        }
      } catch (err) {
        logger.error(`[reminderScheduler] tick failed for reminder ${reminder._id}`, err)
      }
    }
  } catch (err) {
    // A tick failure must log and never crash the process.
    logger.error('[reminderScheduler] tick failed', err)
  }
}

let timer: NodeJS.Timeout | null = null

// R13-ROB-08 - same overlap guard as the checkout sweeper: a 60 s
// tick must not start a second reminder pass while the previous one
// is still running. The ReminderFiring claim index remains the
// exactly-once guard underneath; this skips the wasted work.
const guardedReminderTick = createNonOverlappingTick(
  () => runReminderTick(),
  () => logger.warn('[reminderScheduler] Tick skipped: previous tick still running'),
)

export const startReminderScheduler = (): NodeJS.Timeout | null => {
  if (process.env.BC_REMINDERS_SCHEDULER === 'off') {
    logger.info('[reminderScheduler] disabled via BC_REMINDERS_SCHEDULER=off')
    return null
  }
  if (timer) {
    return timer
  }
  // One immediate tick so reminders already due at boot fire without
  // waiting a full interval; then the steady 60 s cadence.
  void guardedReminderTick()
  timer = setInterval(() => {
    void guardedReminderTick()
  }, REMINDER_TICK_MS)
  timer.unref()
  logger.info('[reminderScheduler] started (60s tick)')
  return timer
}

export const stopReminderScheduler = (): void => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
