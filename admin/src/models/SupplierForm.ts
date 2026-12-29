import { z } from 'zod'
import { strings as commonStrings } from '@/lang/common'
import { isPlausiblePhone, isAcceptableWhatsAppNumber } from '@/utils/clientWarnings'

// Opfix27 B (opfix26 C residual) - agency phone truth: new/changed
// numbers must be plausible (9-15 digits) / WhatsApp-normalisable,
// same rules as the API. An unchanged already-saved invalid number
// stays allowed so the agency record remains editable; the page
// warns about it instead of locking every other field.
export const makeSchema = (existingPhone?: string, existingWhatsappNumber?: string) => z.object({
    // E2E-A: whitespace-only agency name refused.
    fullName: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
    email: z.string().email({ message: commonStrings.EMAIL_NOT_VALID }),
    phone: z.string().refine((val) => !val || isPlausiblePhone(val) || val === existingPhone, { message: commonStrings.PHONE_NOT_VALID }).optional(),
    location: z.string().optional(),
    bio: z.string().optional(),
    blacklisted: z.boolean().optional(),
    payLater: z.boolean().optional(),
    // R16 P2-7 + Opfix27 B - mirror the backend normalisation exactly:
    // international (+212...) or Moroccan local (06...), stored
    // canonical E.164. A shape-only check let "123" through to a
    // backend refusal; unchanged legacy value stays editable.
    whatsappNumber: z.string().max(32, { message: commonStrings.FIELD_NOT_VALID })
        .refine((val) => !val.trim() || isAcceptableWhatsAppNumber(val) || val === existingWhatsappNumber, { message: commonStrings.PHONE_NOT_VALID })
        .optional(),
    licenseRequired: z.boolean().optional(),
    minimumRentalDays: z.string().refine((val) => !val || /^\d+$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
    priceChangeRate: z.string().refine((val) => !val || /^-?\d+(\.\d+)?$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
    supplierCarLimit: z.string().refine((val) => !val || /^\d+$/.test(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
    notifyAdminOnNewCar: z.boolean().optional(),
    // Publish gate: false = agency + its cars hidden from the public
    // storefront until published from this form.
    publiclyListed: z.boolean().optional(),
    ice: z.string().max(50, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    registreCommerce: z.string().max(100, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    identifiantFiscal: z.string().max(50, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    patente: z.string().max(50, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    rib: z.string().max(34, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    fiscalAddress: z.string().max(500, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    city: z.string().max(100, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    vatEnabled: z.boolean().optional(),
    vatRate: z.string().refine((val) => !val || (/^\d+(\.\d+)?$/.test(val) && Number(val) >= 0 && Number(val) <= 100), { message: commonStrings.FIELD_NOT_VALID }).optional(),
    contractTermsFr: z.string().max(20000, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    contractTermsAr: z.string().max(20000, { message: commonStrings.FIELD_NOT_VALID }).optional(),
    // Car-Pro R2 (P1.12): print settings subset.
    printMaskPrices: z.boolean().optional(),
    printCopies: z.string().refine((val) => !val || val === '1' || val === '2', { message: commonStrings.FIELD_NOT_VALID }).optional(),
    printReviewLink: z.string().max(500, { message: commonStrings.FIELD_NOT_VALID }).refine((val) => !val.trim() || /^https?:\/\/\S+$/.test(val.trim()), { message: commonStrings.FIELD_NOT_VALID }).optional(),
    printFooterCode: z.string().max(40, { message: commonStrings.FIELD_NOT_VALID }).optional()
})

export const schema = makeSchema()

export type FormFields = z.infer<typeof schema>
