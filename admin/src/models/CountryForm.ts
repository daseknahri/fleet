import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'
import { supplierSchema } from '@/models/common'

const countryNameSchema = z.object({
  language: z.string(),
  // E2E-A: whitespace-only name refused.
  name: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.REQUIRED })
})


export const schema = z.object({
  names: z.array(countryNameSchema),
  supplier: supplierSchema.optional()
})

export type FormFields = z.infer<typeof schema>
