import { z } from 'zod'
import { isPlausiblePhone } from '@/utils/clientWarnings'
import { intervalToDuration } from 'date-fns'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { supplierSchema, optionSchema } from '@/models/common'

// Opfix27 B - additional-driver phone follows the same plausible
// rule as every other phone (9-15 digits); an unchanged saved
// implausible number stays editable on UpdateBooking.
export const makeSchema = (existingAdditionalDriverPhone?: string) => z.object({
  supplier: supplierSchema.optional(),
  driver: optionSchema.optional(),
  pickupLocation: optionSchema.optional(),
  dropOffLocation: optionSchema.optional(),
  car: optionSchema.optional(),
  from: z.date().optional(),
  to: z.date().optional(),
  status: z.enum(bookcarsHelper.getAllBookingStatuses() as [string, ...string[]]),
  // User rulings 18 Dec 2026: staff channel dropdown + deposit cash/wire.
  channel: z.enum(['whatsapp', 'phone', 'walkIn']).optional(),
  depositMethod: z.enum(['cash', 'wire']).optional(),
  cancellation: z.boolean().default(false).optional(),
  amendments: z.boolean().default(false).optional(),
  theftProtection: z.boolean().default(false).optional(),
  collisionDamageWaiver: z.boolean().default(false).optional(),
  fullInsurance: z.boolean().default(false).optional(),
  additionalDriver: z.boolean().default(false).optional(),
  additionalDriverFullName: z.string().optional(),
  additionalDriverEmail: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }).optional().or(z.literal('')),
  additionalDriverPhone: z.string().refine(val => !val || isPlausiblePhone(val) || val === existingAdditionalDriverPhone, {
    message: commonStrings.PHONE_NOT_VALID,
  }).optional(),
  additionalDriverBirthDate: z.date().refine((val) => {
    if (!val) {
      return true // skip validation if no value
    }
    const now = new Date()
    const sub = intervalToDuration({ start: val, end: now }).years ?? 0
    return sub >= env.MINIMUM_AGE
  }).optional(),
})

export const schema = makeSchema()

export type FormFields = z.infer<typeof schema>

// CreateBooking 400 fix (19 Dec 2026): the create form's required
// guards. The shared schema above stays permissive for UpdateBooking
// (an existing booking may legitimately hold Cancelled/Paid) and
// QuickCreate (its own required checks); creating a NEW staff
// reservation requires every picker + both dates, and the only
// creatable status is Pending — the backend 400s Cancelled/Deposit/
// Paid at create, so the form must never offer or submit them.
const requiredOption = optionSchema.extend({ _id: z.string().min(1) })
const requiredSupplier = supplierSchema.extend({ _id: z.string().min(1) })

export const createSchema = schema.extend({
  supplier: requiredSupplier,
  driver: requiredOption,
  pickupLocation: requiredOption,
  dropOffLocation: requiredOption,
  car: requiredOption,
  from: z.date(),
  to: z.date(),
  status: z.literal('pending'),
  channel: z.enum(['whatsapp', 'phone', 'walkIn']),
}).superRefine((data, ctx) => {
  if (data.from >= data.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: commonStrings.FIELD_NOT_VALID })
  }
  // An additional driver without identity fields used to reach the
  // backend and fail the Mongoose save as a 500; require them here.
  if (data.additionalDriver) {
    if (!data.additionalDriverFullName?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverFullName'], message: commonStrings.REQUIRED })
    }
    if (!data.additionalDriverEmail?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverEmail'], message: commonStrings.REQUIRED })
    }
    if (!data.additionalDriverPhone?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverPhone'], message: commonStrings.REQUIRED })
    }
    if (!data.additionalDriverBirthDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverBirthDate'], message: commonStrings.REQUIRED })
    }
  }
})

export type CreateFormFields = z.infer<typeof createSchema>
