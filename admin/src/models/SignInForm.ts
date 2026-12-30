import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'

export const schema = z.object({
  email: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }),
  password: z.string().min(1, { message: commonStrings.PASSWORD_ERROR }),
  stayConnected: z.boolean().optional()
})

export type FormFields = z.infer<typeof schema>
