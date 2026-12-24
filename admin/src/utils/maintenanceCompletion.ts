/**
 * Maintenance completion feedback (24 Dec 2026 eye batch) - pure.
 *
 * Completing a job/service has four operator-visible outcomes and the
 * UI must name which one happened, in the operator's language:
 *  - nextDue: a schedule closed and the next alarm exists (show its
 *    localized due date / mileage);
 *  - completedNoNext: a schedule closed, no next alarm (no interval);
 *  - ambiguous: several schedules match car + type, NOTHING closed -
 *    the operator must link the job or complete the right schedule;
 *  - noScheduleClosed: job completed, no schedule matched at all.
 */

export interface CompletionScheduleLike {
  _id?: string
  nextDueDate?: Date | string
  nextDueMileage?: number
  effectiveNextDueMileage?: number | null
}

export type CompletionFeedbackKind = 'nextDue' | 'completedNoNext' | 'ambiguous' | 'noScheduleClosed'

export interface CompletionFeedback {
  kind: CompletionFeedbackKind
  nextSchedule?: CompletionScheduleLike
}

export const completionFeedbackForWorkOrder = (
  saved: { scheduleMatchAmbiguous?: boolean, completedScheduleId?: string, nextScheduleId?: string },
  schedules: CompletionScheduleLike[],
): CompletionFeedback => {
  if (saved.scheduleMatchAmbiguous) {
    return { kind: 'ambiguous' }
  }
  if (!saved.completedScheduleId) {
    return { kind: 'noScheduleClosed' }
  }
  if (!saved.nextScheduleId) {
    return { kind: 'completedNoNext' }
  }
  const nextSchedule = schedules.find((schedule) => schedule._id === saved.nextScheduleId)
  return nextSchedule ? { kind: 'nextDue', nextSchedule } : { kind: 'completedNoNext' }
}

export const completionFeedbackForService = (
  nextSchedule: CompletionScheduleLike | null | undefined,
): CompletionFeedback => (nextSchedule
  ? { kind: 'nextDue', nextSchedule }
  : { kind: 'completedNoNext' })
