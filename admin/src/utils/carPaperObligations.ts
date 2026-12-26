import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'

/**
 * 26 Dec 2026 (adjusted C) — car form paper rows are the recurrent
 * expense: amount + expiry on the car form create/update the yearly
 * recurring obligation (assurance / visite / vignette / GPS), so the
 * due appears in Papers & recurring money without retyping it there.
 * Credit/leasing needs no row here: its instalment + next due live
 * in car financing and the due is derived from it (never duplicated).
 *
 * Editing the expiry in the car detail syncs the next due: the
 * obligation anchor moves to the edited expiry (GPS: its next
 * due), keeping its frequency. Clearing the amount stops the
 * obligation. The paper file itself is separate and manual in
 * the car detail: delete the old paper, add the new one.
 */
export interface CarPaperAmountRow {
  kind: bookcarsTypes.RecurringObligationKind
  /** Localised label, used for the obligation title. */
  label: string
  amount?: number
  /** Expiry (papers) or next due (GPS); required with an amount. */
  dueDate?: Date | null
}

const carIdOf = (obligation: bookcarsTypes.RecurringObligation): string => (
  typeof obligation.car === 'string' ? obligation.car : obligation.car?._id || ''
)

const isGps = (obligation: bookcarsTypes.RecurringObligation): boolean => (
  obligation.kind === bookcarsTypes.RecurringObligationKind.Other
  && ((typeof obligation.category === 'object' && obligation.category?.name?.trim().toLowerCase() === 'gps')
    || /^gps\b/i.test(obligation.title || ''))
)

export const findCarPaperObligation = (
  obligations: bookcarsTypes.RecurringObligation[],
  carId: string,
  kind: bookcarsTypes.RecurringObligationKind,
): bookcarsTypes.RecurringObligation | undefined => obligations.find((obligation) => (
  obligation.active
  && carIdOf(obligation) === carId
  && (kind === bookcarsTypes.RecurringObligationKind.Other
    ? isGps(obligation)
    : obligation.kind === kind)
))

export const syncCarPaperObligations = async (input: {
  carId: string
  carName: string
  supplier?: string
  rows: CarPaperAmountRow[]
}): Promise<void> => {
  const wanted = input.rows.filter((row) => (row.amount || 0) > 0)
  const obligations = await RecurringObligationService.list()
  for (const row of input.rows) {
    const existing = findCarPaperObligation(obligations, input.carId, row.kind)
    if (!wanted.includes(row)) {
      // Amount cleared in the car form = stop this recurrent expense.
      if (existing?._id) {
        await RecurringObligationService.deactivate(existing._id)
      }
      continue
    }
    const title = `${row.label} ${input.carName}`.trim()
    if (existing?._id) {
      await RecurringObligationService.update(existing._id, {
        supplier: input.supplier,
        car: input.carId,
        kind: row.kind,
        category: typeof existing.category === 'string'
          ? existing.category
          : existing.category?._id || undefined,
        title: existing.title || title,
        amount: row.amount as number,
        frequency: existing.frequency,
        frequencyMonths: existing.frequencyMonths,
        // Expiry edit in car detail = next due sync.
        firstDueDate: row.dueDate as Date,
        vendor: existing.vendor,
        active: true,
      })
    } else {
      await RecurringObligationService.create({
        supplier: input.supplier,
        car: input.carId,
        kind: row.kind,
        title,
        amount: row.amount as number,
        frequency: bookcarsTypes.RecurringFrequency.Annual,
        firstDueDate: row.dueDate as Date,
        active: true,
      })
    }
  }
}
