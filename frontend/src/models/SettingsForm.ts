import { z } from 'zod'
import { isPlausiblePhone } from '@/utils/formValidation'
import { intervalToDuration } from 'date-fns'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'


export const schema = z.object({
  fullName: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.REQUIRED_FIELD }),
  email: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }),
  // E2E-A: plausible 9-15 digit rule, not any-locale mobile
  // (a 7-digit number passed before, admin parity).
  phone: z.string().refine(isPlausiblePhone, { message: commonStrings.PHONE_NOT_VALID }),
  birthDate: z.date({ message: commonStrings.REQUIRED_FIELD }).refine((value) => {
    const sub = intervalToDuration({ start: value, end: new Date() }).years ?? 0
    return sub >= env.MINIMUM_AGE
  }, { message: commonStrings.BIRTH_DATE_NOT_VALID }),
  location: z.string().optional(),
  bio: z.string().optional(),
})

export type FormFields = z.infer<typeof schema>
