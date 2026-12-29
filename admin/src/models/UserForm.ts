import { z } from 'zod'
import { intervalToDuration } from 'date-fns'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import env from '@/config/env.config'
import { isPlausiblePhone, isAcceptableWhatsAppNumber } from '@/utils/clientWarnings'

// Opfix26 C (operator gap 12) - a 7-digit phone (0521454) passed the
// old any-locale mobile check and was stored as usable contact.
// New/changed numbers must be plausible (9-15 digits). An unchanged
// already-saved invalid number stays allowed so existing records
// remain editable; the form warns about it instead of locking the
// operator out of every other field.
export const makeSchema = (existingPhone?: string, existingWhatsappNumber?: string) => z.object({
  // F5b (W2-22): the full name must be non-blank — the server requires
  // it and an empty name used to pass zod and fail server-side generic.
  fullName: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
  // Phone-only walk-in client: email may be empty (never invented);
  // the superRefine below requires a phone instead for clients and
  // keeps email mandatory for login accounts (supplier/admin).
  email: z.string().refine((val) => !val.trim() || z.string().email().safeParse(val.trim()).success, { message: commonStrings.EMAIL_NOT_VALID }),
  phone: z.string().refine((val) => !val || isPlausiblePhone(val) || val === existingPhone, { message: commonStrings.PHONE_NOT_VALID }).optional(),
  // Opfix27 B - WhatsApp must satisfy the WhatsApp rule the API
  // enforces (normalisable to international), not just plausible-phone.
  whatsappNumber: z.string().refine((val) => !val || isAcceptableWhatsAppNumber(val) || val === existingWhatsappNumber, { message: commonStrings.PHONE_NOT_VALID }).optional(),
  location: z.string().optional(),
  bio: z.string().optional(),
  type: z.enum([...bookcarsHelper.getAllUserTypes()] as [string, ...string[]]),
  birthDate: z.date().refine((value) => {
    if (value) {
      const sub = intervalToDuration({ start: value, end: new Date() }).years ?? 0
      return sub >= env.MINIMUM_AGE
    }
    return true
  }, { message: commonStrings.BIRTH_DATE_NOT_VALID }).optional(),
  blacklisted: z.boolean().optional(),
  cinNumber: z.string().max(50).optional(),
  cinExpiry: z.date().optional().nullable(),
  passportNumber: z.string().max(50).optional(),
  passportExpiry: z.date().optional().nullable(),
  licenseNumber: z.string().max(50).optional(),
  licenseExpiry: z.date().optional().nullable(),
  clientType: z.string().optional(),
  clientStatus: z.string().optional(),
  companyName: z.string().max(100).optional(),
  companyRegistration: z.string().max(100).optional(),
  companyContactName: z.string().max(100).optional(),
  // Car-Pro R2 (P1.6): company ICE - empty or exactly 15 digits
  // (spaces/hyphens tolerated, same rule as the API).
  companyIce: z.string().max(20).refine((val) => !val.trim() || /^\d{15}$/.test(val.replace(/[\s-]+/g, '')), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  consentGiven: z.boolean().optional(),
  consentScope: z.array(z.string()).optional(),
  payLater: z.boolean().optional(),
  licenseRequired: z.boolean().optional(),
  minimumRentalDays: z.string().refine((val) => !val || /^\d+$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  priceChangeRate: z.string().refine((val) => !val || /^-?\d+(\.\d+)?$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  supplierCarLimit: z.string().refine((val) => !val || /^\d+$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  notifyAdminOnNewCar: z.boolean().optional()
}).superRefine((data, ctx) => {
  const isClient = data.type === bookcarsTypes.UserType.User
  if (!data.email?.trim() && isClient && !data.phone?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['phone'],
      message: commonStrings.PHONE_REQUIRED_NO_EMAIL,
    })
  }
  if (!data.email?.trim() && !isClient) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['email'],
      message: commonStrings.REQUIRED,
    })
  }
  // F5b (W2-18): a company client needs a company name — the same rule
  // the server enforces (clientType is always set by the form).
  if (data.clientType === bookcarsTypes.ClientType.Company && !data.companyName?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['companyName'],
      message: commonStrings.COMPANY_REQUIRED,
    })
  }
})

export const schema = makeSchema()

export type FormFields = z.infer<typeof schema>
