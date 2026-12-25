import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'

export const schema = z.object({
  email: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }),
  // E2E-A: whitespace-only subject/message is not a message.
  subject: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
  message: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
})

export type FormFields = z.infer<typeof schema>
