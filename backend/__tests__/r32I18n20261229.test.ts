import fs from 'node:fs'
import path from 'node:path'
import i18n, { tDefault, tFor } from '../src/lang/i18n'
import { tForRequest } from '../src/utils/apiError'
import {
  clientTemplate,
  contractWhatsAppUrl,
  invoiceWhatsAppUrl,
  normalizeClientLanguage,
} from '../../admin/src/utils/whatsapp'
import {
  agencyLocaleForLanguage,
  formatAgencyDateValue,
} from '../../admin/src/utils/agencyDateCore'

// R32 gap-hunt #1 + #6 - per-call explicit locale (no shared mutable
// i18n.locale race/leak) and WhatsApp prefills in the client's
// language. Unit + source pins, no DB.

const ARABIC = /[\u0600-\u06FF]/
const root = path.join(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const sleep = (ms: number) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

describe('R32 concurrent mail locales do not race (gap-hunt #1)', () => {
  it('interleaved ar + fr mails keep greeting and sign-off in their own language', async () => {
    const localeBefore = i18n.locale
    // Same shape as bookingController.notify: translate, await (save +
    // counter), translate again. With the old shared i18n.locale the
    // second mail flipped the first mail's sign-off.
    const buildMail = async (language: string, name: string) => {
      const hello = tFor(language, 'HELLO')
      await sleep(language === 'ar' ? 25 : 1)
      const regards = tFor(language, 'REGARDS')
      return `${hello}${name} ${regards}`
    }
    const [arMail, frMail] = await Promise.all([
      buildMail('ar', 'ClientA'),
      buildMail('fr', 'ClientF'),
    ])
    expect(arMail).toMatch(ARABIC)
    expect(arMail).not.toContain('Bonjour')
    expect(arMail).not.toContain('Cordialement')
    expect(frMail).toContain('Bonjour ClientF')
    expect(frMail).toContain('Cordialement')
    expect(frMail).not.toMatch(ARABIC)
    // The shared store locale is never mutated by a translation.
    expect(i18n.locale).toBe(localeBefore)
  })

  it('unset/unsupported recipient language falls back to the agency default', () => {
    expect(tFor(undefined, 'HELLO')).toBe(tDefault('HELLO'))
    expect(tFor(null, 'HELLO')).toBe(tDefault('HELLO'))
    expect(tFor('de', 'HELLO')).toBe(tDefault('HELLO'))
    expect(tFor('ar-MA', 'HELLO')).toMatch(ARABIC)
    expect(tFor('FR', 'HELLO')).toContain('Bonjour')
  })
})

describe('R32 API errors follow the request language (gap-hunt #1)', () => {
  const req = (headers: Record<string, string>, params: Record<string, string> = {}) => ({
    headers, params, query: {},
  }) as never

  it('an Arabic mail never leaks into a later French/English error', async () => {
    // Simulate the Arabic-recipient mail that used to flip the global.
    expect(tFor('ar', 'HELLO')).toMatch(ARABIC)
    await sleep(1)
    expect(tForRequest(req({ 'accept-language': 'fr' }), 'ERROR')).toContain('Erreur interne')
    expect(tForRequest(req({ 'accept-language': 'en' }), 'ERROR')).toContain('Internal Error')
    expect(tForRequest(req({ 'accept-language': 'ar-MA,fr;q=0.8' }), 'ERROR')).toMatch(ARABIC)
    expect(tForRequest(req({}, { language: 'es' }), 'ERROR')).toContain('Error interno')
    // No language signal at all: deterministic English, never the
    // last mail recipient's language.
    expect(tForRequest(req({}), 'ERROR')).toContain('Internal Error')
  })
})

describe('R32 source pins: no shared-locale mutation remains', () => {
  it('no i18n.locale assignment or bare i18n.t outside lang/i18n.ts', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => {
        const full = path.join(dir, entry.name)
        return entry.isDirectory() ? walk(full) : [full]
      })
    const offenders: string[] = []
    for (const file of walk(path.join(root, 'backend/src'))) {
      if (!file.endsWith('.ts') || file.endsWith(path.join('lang', 'i18n.ts'))) {
        continue
      }
      const src = fs.readFileSync(file, 'utf8')
      if (/i18n\.locale\s*=/.test(src) || src.includes('i18n.t(')) {
        offenders.push(path.relative(root, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('mail sites translate for the recipient, errors for the request', () => {
    const booking = read('backend/src/controllers/bookingController.ts')
    expect(booking).toContain("tFor(user.language, 'HELLO')")
    expect(booking).toContain("tFor(user.language, 'BOOKING_CONFIRMED_SUBJECT_PART1')")
    expect(booking).toContain("tFor(driver.language, 'BOOKING_UPDATED_NOTIFICATION_PART1')")
    expect(booking).toContain("tFor(admin.language, 'BOOKING_PAID_NOTIFICATION')")
    expect(booking).toContain("sendCaughtError(res, err, tForRequest(req, 'ERROR'))")
    const sweeper = read('backend/src/utils/checkoutSweeper.ts')
    expect(sweeper).toContain("tFor(recipient.language, 'BOOKING_HELD_FOR_REVIEW_SUBJECT_PART1')")
    expect(sweeper).toContain("tFor(owner.language, 'HELLO')")
    expect(sweeper).toContain("tFor(driver.language, 'BOOKING_HOLD_EXPIRED_SUBJECT_PART1')")
    const user = read('backend/src/controllers/userController.ts')
    expect(user).toContain("tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT')")
    expect(user).toContain("tForRequest(req, 'SMTP_ERROR')")
  })
})

describe('R32 WhatsApp prefill follows the client language (gap-hunt #6)', () => {
  // Operator UI bundle in French; getString reads another language
  // without mutating the bundle (localized-strings contract).
  const bundle = {
    WA_CONTRACT_MESSAGE: 'Bonjour {client}, votre contrat {reference} ({car}) du {from} au {to}. {agency}',
    WA_INVOICE_MESSAGE: 'Bonjour {client}, facture {number} : {amount} {currency}. {agency}',
    getString: (key: string, language?: string | null) => {
      const ar: Record<string, string> = {
        WA_CONTRACT_MESSAGE: '\u0645\u0631\u062D\u0628\u0627 {client}\u060C \u0639\u0642\u062F\u0643 {reference} ({car}) \u0645\u0646 {from} \u0625\u0644\u0649 {to}. {agency}',
        WA_INVOICE_MESSAGE: '\u0645\u0631\u062D\u0628\u0627 {client}\u060C \u0641\u0627\u062A\u0648\u0631\u0629 {number}: {amount} {currency}. {agency}',
      }
      const fr: Record<string, string> = {
        WA_CONTRACT_MESSAGE: 'Bonjour {client}, votre contrat {reference} ({car}) du {from} au {to}. {agency}',
        WA_INVOICE_MESSAGE: 'Bonjour {client}, facture {number} : {amount} {currency}. {agency}',
      }
      if (language === 'ar') {
        return ar[key] || null
      }
      if (language === 'fr') {
        return fr[key] || null
      }
      return null
    },
  }
  const textOf = (url: string | null) => decodeURIComponent((url || '').split('?text=')[1] || '')

  it('Arabic client + French operator gets an Arabic contract prefill', () => {
    const url = contractWhatsAppUrl({
      phone: '0612345678',
      template: clientTemplate(bundle, 'WA_CONTRACT_MESSAGE', 'ar'),
      clientName: 'ClientA',
      reference: 'GA-1',
      carLabel: 'Clio',
      fromText: formatAgencyDateValue(new Date('2027-01-15T12:00:00Z'), agencyLocaleForLanguage('ar')),
      toText: formatAgencyDateValue(new Date('2027-01-20T12:00:00Z'), agencyLocaleForLanguage('ar')),
      agencyName: 'Agency',
    })
    const text = textOf(url)
    expect(text).toMatch(ARABIC)
    expect(text).toContain('ClientA')
    expect(text).toContain('GA-1')
    expect(text).not.toContain('Bonjour')
  })

  it('French client gets a French invoice prefill with French date/amount shape', () => {
    const url = invoiceWhatsAppUrl({
      phone: '0612345678',
      template: clientTemplate(bundle, 'WA_INVOICE_MESSAGE', 'fr'),
      clientName: 'ClientF',
      agencyName: 'Agency',
      invoiceNumber: 'INV-1',
      amountText: '1 234,00',
      currency: 'MAD',
    })
    const text = textOf(url)
    expect(text).toContain('Bonjour ClientF')
    expect(text).toContain('facture INV-1')
    expect(text).not.toMatch(ARABIC)
    const frDate = formatAgencyDateValue(new Date('2027-01-15T12:00:00Z'), agencyLocaleForLanguage('fr'))
    expect(frDate).toMatch(/jan/)
  })

  it('unset/unsupported client language falls back to the operator template', () => {
    expect(clientTemplate(bundle, 'WA_CONTRACT_MESSAGE', undefined))
      .toBe(bundle.WA_CONTRACT_MESSAGE)
    expect(clientTemplate(bundle, 'WA_CONTRACT_MESSAGE', 'de'))
      .toBe(bundle.WA_CONTRACT_MESSAGE)
    expect(normalizeClientLanguage('ar-MA')).toBe('ar')
    expect(normalizeClientLanguage('')).toBeUndefined()
  })

  it('payloads carry driver language and every send site selects by it', () => {
    expect(read('backend/src/controllers/bookingController.ts'))
      .toContain("select: '_id fullName avatar phone verified email language'")
    expect(read('backend/src/controllers/invoiceController.ts'))
      .toContain("{ path: 'driver', select: 'fullName email phone language' }")
    expect(read('backend/src/controllers/rentalPaymentController.ts'))
      .toContain("{ path: 'driver', select: 'fullName email phone language' }")
    expect(read('admin/src/components/ContractOperations.tsx'))
      .toContain("clientTemplate(strings, 'WA_CONTRACT_MESSAGE', whatsApp.clientLanguage)")
    expect(read('admin/src/pages/UpdateBooking.tsx'))
      .toContain("'SIGNING_WA_MESSAGE'")
    expect(read('admin/src/pages/UpdateBooking.tsx'))
      .toContain('clientLanguage: typeof booking.driver')
    expect(read('admin/src/pages/Invoices.tsx'))
      .toContain("clientTemplate(strings, 'WA_INVOICE_MESSAGE', clientLanguage(invoice))")
    expect(read('admin/src/pages/Payments.tsx'))
      .toContain("clientTemplate(strings, 'WA_CHASE_MSG', clientLanguage)")
    // All four templates exist in every shipped bundle language.
    for (const [file, key] of [
      ['admin/src/lang/contract-operations.ts', 'WA_CONTRACT_MESSAGE'],
      ['admin/src/lang/invoices.ts', 'WA_INVOICE_MESSAGE'],
      ['admin/src/lang/payments.ts', 'WA_CHASE_MSG'],
      ['admin/src/lang/booking.ts', 'SIGNING_WA_MESSAGE'],
    ] as const) {
      expect(read(file).split(key).length - 1).toBe(4)
    }
  })
})
