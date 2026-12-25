import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'
import { isPlausiblePhone } from '@/utils/clientWarnings'

// Opfix27 B (opfix26 C residual) - same plausible-phone rule as the
// API (9-15 digits); an unchanged already-saved invalid number stays
// allowed so Settings remains editable, with a warning on the page.
export const makeSchema = (existingPhone?: string) => z.object({
  fullName: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
  email: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }),
  phone: z.string().refine((value) => !value || isPlausiblePhone(value) || value === existingPhone, { message: commonStrings.PHONE_NOT_VALID }).optional(),
  location: z.string().optional(),
  bio: z.string().optional(),
})

export const schema = makeSchema()

export type FormFields = z.infer<typeof schema>
