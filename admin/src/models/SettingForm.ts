import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'

// const numberRegex = /^\d+(\.\d+)?$/
const numberRegex = /^\d+$/

const validateHour = (val: string) => {
  const hour = parseFloat(val)
  return Number.isFinite(hour) && hour >= 0 && hour <= 23
}

export const schema = z.object({
  // F8 / W5 S4 — the old `!val ||` escape let an empty string through,
  // which the form then sent as Number('') = 0. Empty and zero are now
  // rejected: counts must be integers >= 1, hours integers 0-23.
  // E2E-A: capped at a year of hours - 999999 passed before.
  minPickupHours: z.string().refine((val) => numberRegex.test(val) && Number.parseFloat(val) >= 1 && Number.parseFloat(val) <= 8760, { message: commonStrings.FIELD_NOT_VALID }),
  minRentalHours: z.string().refine((val) => numberRegex.test(val) && Number.parseFloat(val) >= 1 && Number.parseFloat(val) <= 8760, { message: commonStrings.FIELD_NOT_VALID }),
  minPickupDropoffHour: z.string().refine((val) => numberRegex.test(val) && validateHour(val), { message: commonStrings.FIELD_NOT_VALID }),
  maxPickupDropoffHour: z.string().refine((val) => numberRegex.test(val) && validateHour(val), { message: commonStrings.FIELD_NOT_VALID }),
}).superRefine((data, ctx) => {
  // E2E-A: pickup window cannot start after it ends.
  if (Number(data.minPickupDropoffHour) > Number(data.maxPickupDropoffHour)) {
    ctx.addIssue({ code: 'custom', path: ['maxPickupDropoffHour'], message: commonStrings.FIELD_NOT_VALID })
  }
})

export type FormFields = z.infer<typeof schema>
