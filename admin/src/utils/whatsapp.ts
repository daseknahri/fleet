/**
 * GA-PAR-23 — WhatsApp send actions.
 *
 * Pure helpers for the wa.me deep-link actions (invoice send, contract send).
 * This matches the level the competitor implements: a deep link that opens
 * WhatsApp with prefilled text. There is NO WhatsApp API integration here —
 * no new env vars, no new dependencies, no backend calls. The operator's
 * own WhatsApp (web/app) sends the message; nothing is sent by the product.
 *
 * Phone numbers are never fabricated: when the stored client phone is
 * missing or cannot be normalised to a plausible international digit
 * string, the helpers return null and the caller renders the action
 * disabled with the WA_NO_PHONE tooltip.
 */

/** Normalise a stored client phone to the digit string wa.me expects. */
export const normalizeWhatsAppPhone = (raw: string | undefined | null): string | null => {
  if (!raw || typeof raw !== 'string') {
    return null
  }
  let digits = raw.trim()
  if (!digits) {
    return null
  }
  if (digits.startsWith('+')) {
    digits = digits.slice(1)
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2)
  }
  digits = digits.replace(/\D/g, '')
  // Moroccan national format (06/07…) → international (212…).
  if (digits.startsWith('0')) {
    digits = `212${digits.slice(1)}`
  }
  if (!/^\d{9,15}$/.test(digits)) {
    return null
  }
  return digits
}

/** Languages the admin bundles ship (fr/ar first-class, en/es too). */
export type WhatsAppClientLanguage = 'en' | 'fr' | 'ar' | 'es'

export const normalizeClientLanguage = (
  value: string | undefined | null,
): WhatsAppClientLanguage | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const code = value.trim().toLowerCase().slice(0, 2)
  return code === 'en' || code === 'fr' || code === 'ar' || code === 'es'
    ? code
    : undefined
}

export interface LocalizedTemplateBundle {
  getString: (key: string, language?: string | null) => string | null
  [key: string]: unknown
}

/**
 * R32 (gap-hunt #6): pick a WhatsApp prefill template in the CLIENT's
 * stored language (User.language, carried in the booking/invoice/
 * receivable payloads), not the operator's UI language. Falls back to
 * the operator's current bundle string when the client language is
 * unset/unsupported or the key is missing there - byte-identical to
 * the old behaviour. getString reads another language without
 * mutating the shared bundle's language.
 */
export const clientTemplate = (
  bundle: LocalizedTemplateBundle,
  key: string,
  clientLanguage: string | undefined | null,
): string => {
  const language = normalizeClientLanguage(clientLanguage)
  if (language) {
    const localized = bundle.getString(key, language)
    if (localized) {
      return localized
    }
  }
  const current = bundle[key]
  return typeof current === 'string' ? current : ''
}

/** Replace {key} placeholders in a localised template string. */
export const formatTemplate = (template: string, values: Record<string, string>): string => (
  template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '')
)

/** Build the wa.me deep link for a phone + prefilled message, or null. */
export const buildWhatsAppUrl = (phone: string | undefined | null, message: string): string | null => {
  const digits = normalizeWhatsAppPhone(phone)
  if (!digits || !message) {
    return null
  }
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
}

export interface InvoiceWhatsAppInput {
  phone?: string | null
  template: string
  clientName: string
  agencyName: string
  invoiceNumber: string
  amountText: string
  currency: string
}

export const invoiceWhatsAppUrl = (input: InvoiceWhatsAppInput): string | null => {
  const message = formatTemplate(input.template, {
    client: input.clientName,
    agency: input.agencyName,
    number: input.invoiceNumber,
    amount: input.amountText,
    currency: input.currency,
  })
  return buildWhatsAppUrl(input.phone, message)
}

export interface ContractWhatsAppInput {
  phone?: string | null
  template: string
  clientName: string
  reference: string
  carLabel: string
  fromText: string
  toText: string
  agencyName: string
}

export const contractWhatsAppUrl = (input: ContractWhatsAppInput): string | null => {
  const message = formatTemplate(input.template, {
    client: input.clientName,
    reference: input.reference,
    car: input.carLabel,
    from: input.fromText,
    to: input.toText,
    agency: input.agencyName,
  })
  return buildWhatsAppUrl(input.phone, message)
}

/**
 * Full-SAAS gap hunt 2026-12-24 (Track D) — daily WhatsApp templates.
 * Prefilled wa.me links only; the operator edits and sends. Templates
 * are supplied by the caller's i18n bundle with {client} {car} {date}
 * {amount} {currency} {agency} placeholders.
 */
export type WhatsAppTemplateKind = 'confirmation' | 'pickupReminder' | 'returnReminder' | 'balanceChase' | 'ribSend'
export interface DailyWhatsAppInput {
  phone?: string | null
  template: string
  clientName: string
  carLabel?: string
  dateText?: string
  amountText?: string
  currency?: string
  agencyName?: string
}
export const dailyWhatsAppUrl = (input: DailyWhatsAppInput): string | null => {
  const message = formatTemplate(input.template, {
    client: input.clientName,
    car: input.carLabel || '',
    date: input.dateText || '',
    amount: input.amountText || '',
    currency: input.currency || '',
    agency: input.agencyName || '',
  }).replace(/\s+/g, ' ').trim()
  return buildWhatsAppUrl(input.phone, message)
}

/**
 * Lane E 28 Dec 2026 — remote-signing link send. Same wa.me level as the
 * contract/invoice sends: the operator's WhatsApp sends a prefilled
 * message carrying the capability link; nothing is sent by the product.
 * Null when there is no link or no usable client phone.
 */
export interface SigningWhatsAppInput {
  phone?: string | null
  template: string
  clientName: string
  link: string
  expiresText?: string
}

export const signingWhatsAppUrl = (input: SigningWhatsAppInput): string | null => {
  if (!input.link) {
    return null
  }
  const message = formatTemplate(input.template, {
    client: input.clientName,
    link: input.link,
    expires: input.expiresText || '',
  }).replace(/\s+/g, ' ').trim()
  return buildWhatsAppUrl(input.phone, message)
}
