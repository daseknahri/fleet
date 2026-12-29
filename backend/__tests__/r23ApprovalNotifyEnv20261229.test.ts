import fs from 'node:fs'
import path from 'node:path'
import { commercialConfigFromEnv } from '../src/utils/commercial'
import {
  approvalCreatedNotification,
  approvalDecidedNotification,
  approvalNotificationLocale,
  escapeApprovalNotificationHtml,
  renderApprovalReasonText,
} from '../src/utils/approvalNotification'
import { APPROVAL_REASON_CODES } from '../src/utils/approvalPolicy'

// R23 (gap-hunt #2 + #3) - founding-price env drift + approval
// notification localization. Unit + source pins (no DB):
//  #2 .env.example (and the provisioning pack, the other file a
//     deploy copies) said setup=1000 / PRICE_RULED=false / PROPOSED
//     while the code defaults are the 19 Dec ruling (149/mo, setup
//     waived 0, ruled true). Example, provision output and code
//     defaults are now pinned to each other so drift fails here.
//  #3 notifyApprovalCreated + the decide notification hardcoded
//     English and quoted the audit prose. They now render from
//     reasonCode/decisionReasonCode in the recipient's language,
//     with manual/legacy prose as the honest fallback.
const ROOT = path.resolve(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const parseEnvLines = (text: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^(BC_[A-Z0-9_]+)=(.*)$/)
    if (match) {
      out[match[1]] = match[2].trim()
    }
  }
  return out
}

const codeEnvDefault = (key: string): string => {
  const src = read('backend/src/config/env.config.ts')
  const match = src.match(new RegExp(`__env__\\('${key}', false, '([^']*)'\\)`))
  if (!match) {
    throw new Error(`no __env__ default found for ${key}`)
  }
  return match[1]
}

describe('R23 #2 founding price: example/provision/code parity', () => {
  const example = parseEnvLines(read('backend/.env.example'))
  // Price/setup/ruled are the ruled founding terms; trial/grace/
  // enforcement ride along because the example sets them too and a
  // silent drift there changes pilot behaviour the same way.
  const pinnedKeys = [
    'BC_SUBSCRIPTION_MONTHLY_MAD',
    'BC_SUBSCRIPTION_SETUP_MAD',
    'BC_SUBSCRIPTION_PRICE_RULED',
    'BC_SUBSCRIPTION_TRIAL_DAYS',
    'BC_SUBSCRIPTION_GRACE_DAYS',
    'BC_SUBSCRIPTION_ENFORCEMENT',
  ]

  it('.env.example values equal the env.config code defaults', () => {
    for (const key of pinnedKeys) {
      expect(example[key]).toBe(codeEnvDefault(key))
    }
  })

  it('the ruled founding terms are 149/mo, setup waived, ruled', () => {
    expect(example.BC_SUBSCRIPTION_MONTHLY_MAD).toBe('149')
    expect(example.BC_SUBSCRIPTION_SETUP_MAD).toBe('0')
    expect(example.BC_SUBSCRIPTION_PRICE_RULED).toBe('true')
    const fromExample = commercialConfigFromEnv(example)
    const fromDefaults = commercialConfigFromEnv({})
    expect(fromExample.monthlyAmount).toBe(fromDefaults.monthlyAmount)
    expect(fromExample.setupAmount).toBe(0)
    expect(fromExample.priceRuled).toBe(true)
    expect(fromExample.currency).toBe(fromDefaults.currency)
    expect(read('backend/.env.example')).not.toContain('PROPOSED/unruled')
  })

  it('the provisioning pack emits the same ruled terms', async () => {
    // Plain .mjs script, no type declarations (imports as any).
    const prov = await import('../../scripts/provision-client.mjs')
    const { env } = prov.buildProvisionFiles({
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
      city: 'Agadir',
    }, { jwtSecret: 'test-jwt', cookieSecret: 'test-cookie', mongoPassword: 'test-mongo' })
    const provisioned = parseEnvLines(env)
    for (const key of pinnedKeys) {
      expect(provisioned[key]).toBe(codeEnvDefault(key))
    }
    expect(env).not.toContain('BC_SUBSCRIPTION_SETUP_MAD=1000')
    expect(env).not.toContain('proposed/unruled')
  })
})

describe('R23 #3 approval notification localization', () => {
  const coded = {
    subjectType: 'booking-cancel',
    amount: 12000,
    currency: 'MAD',
    reason: 'Staff cancel of booking GA-1: refund 12000 MAD',
    reasonCode: 'booking-cancel-refund',
    reasonParams: { reference: 'GA-1', amount: 12000, currency: 'MAD' },
  }

  it('renders the create notification in fr/ar/en from the reason code', () => {
    const en = approvalCreatedNotification(coded, 'en', 'MAD')
    expect(en.subject).toBe('Approval requested: Booking cancellation 12,000.00 MAD')
    expect(en.body).toContain('Staff cancellation of booking GA-1: refund 12,000.00 MAD.')
    expect(en.body).not.toContain('Staff cancel of booking')

    const fr = approvalCreatedNotification(coded, 'fr', 'MAD')
    expect(fr.subject).toBe('Approbation demandée : Annulation de réservation 12.000,00 MAD')
    expect(fr.body).toContain('Annulation par l’équipe de la réservation GA-1')
    expect(fr.body).not.toContain('Staff cancel')

    const ar = approvalCreatedNotification(coded, 'ar', 'MAD')
    expect(ar.subject).toContain('طلب موافقة')
    expect(ar.body).toContain('إلغاء الحجز \u2068GA-1\u2069 من طرف الفريق')
    expect(ar.body).not.toContain('Staff cancel')

    const es = approvalCreatedNotification(coded, 'es', 'MAD')
    expect(es.subject).toContain('Aprobación solicitada')
    expect(es.body).toContain('Cancelación por el equipo de la reserva GA-1')
  })

  it('localizes charge type, top-up and unconvertible sentences', () => {
    const charge = {
      subjectType: 'contract-charge',
      amount: 15000,
      currency: 'MAD',
      reason: 'Contract charge damage 15000 MAD',
      reasonCode: 'contract-charge',
      reasonParams: {
        chargeType: 'damage', amount: 15000, currency: 'MAD',
        topUpApprovedAmount: 10000, topUpApprovedCurrency: 'MAD',
        topUpShortfallAmount: 5000, topUpShortfallCurrency: 'MAD',
        unconvertible: true,
      },
    }
    expect(approvalCreatedNotification(charge, 'fr', 'MAD').body)
      .toContain('Frais de contrat (dommages) de 15.000,00 MAD.')
    expect(approvalCreatedNotification(charge, 'fr', 'MAD').body)
      .toContain('Complément : déjà approuvé 10.000,00 MAD')
    expect(approvalCreatedNotification(charge, 'ar', 'MAD').body)
      .toContain('رسوم عقد (أضرار) بقيمة \u206615.000,00 MAD\u2069.')
    expect(approvalCreatedNotification(charge, 'en', 'MAD').body)
      .toContain('The approved amount could not be converted')
  })

  it('renders the decision notification in the requester language', () => {
    const decided = {
      subjectType: 'invoice',
      amount: 12000,
      currency: 'MAD',
      decisionReason: '[Owner self-approval] devis checked',
      decisionReasonCode: 'owner-self-approval',
      decisionReasonParams: { note: 'devis checked' },
    }
    const fr = approvalDecidedNotification(decided, true, 'fr', 'MAD')
    expect(fr.subject).toBe('Approbation approuvée : Facture 12.000,00 MAD')
    expect(fr.body).toContain('Auto-approbation du propriétaire.')
    expect(fr.body).toContain('devis checked')
    expect(fr.body).not.toContain('[Owner self-approval]')

    const ar = approvalDecidedNotification(decided, false, 'ar', 'MAD')
    expect(ar.subject).toContain('تم رفض طلب الموافقة')
    expect(ar.body).toContain('موافقة ذاتية من المالك.')

    const en = approvalDecidedNotification(
      { ...decided, decisionReason: 'manager reviewed', decisionReasonCode: undefined, decisionReasonParams: undefined },
      true,
      'en',
      'MAD',
    )
    expect(en.subject).toBe('Approval approved: Invoice 12,000.00 MAD')
    expect(en.body).toContain("decider's note: manager reviewed")
  })

  it('falls back to legacy/manual prose gracefully, stamps localized', () => {
    // Legacy row: no code, English system prose - quoted as-is
    // (params were never stored; nothing is fabricated), ids scrubbed.
    const legacy = approvalCreatedNotification({
      subjectType: 'invoice',
      amount: 12000,
      currency: 'MAD',
      reason: 'Invoice 6b04cce6a1b2c3d4e5f60718 issued above threshold',
    }, 'ar', 'MAD')
    expect(legacy.subject).toContain('طلب موافقة')
    expect(legacy.body).toContain('Invoice E5F60718 issued above threshold')
    expect(legacy.body).not.toContain('6b04cce6a1b2c3d4e5f60718')

    // Manual operator prose is never translated.
    expect(renderApprovalReasonText('fr', undefined, undefined, 'prix négocié avec le client'))
      .toBe('prix négocié avec le client')

    // Legacy decision stamps localize from the prose itself.
    expect(renderApprovalReasonText('fr', undefined, undefined, '[Recovered after rejection] [Owner self-approval] jant fixed'))
      .toContain('Récupéré après rejet.')
    expect(renderApprovalReasonText('ar', undefined, undefined, '[Owner self-approval] solo'))
      .toContain('موافقة ذاتية من المالك.')
    expect(renderApprovalReasonText('en', undefined, undefined, 'Damage hold released'))
      .toBe('Damage hold released.')

    // Coded row with missing params: prose fallback, never half-filled.
    expect(renderApprovalReasonText('fr', 'booking-cancel-refund', { amount: 5 }, 'Staff cancel prose'))
      .toBe('Staff cancel prose')
    // Unknown code / no reason at all.
    expect(renderApprovalReasonText('fr', 'free-text', undefined, 'plain note')).toBe('plain note')
    expect(renderApprovalReasonText('fr', undefined, undefined, undefined)).toBe('')
  })

  it('locale resolution: recipient language wins, fr is the fallback', () => {
    expect(approvalNotificationLocale('ar')).toBe('ar')
    expect(approvalNotificationLocale('EN')).toBe('en')
    expect(approvalNotificationLocale('fr-FR')).toBe('fr')
    expect(approvalNotificationLocale(undefined)).toBe('fr')
    expect(approvalNotificationLocale('de')).toBe('fr')
  })

  it('every reason code renders in every locale (no missing template)', () => {
    const fullParams = {
      reference: 'GA-1', amount: 100, currency: 'MAD', refundAmount: 50,
      keepAmount: 50, chargeType: 'damage', context: 'no-show', number: 'F-1',
      quoteTotal: 200, bookingTotal: 100, diff: 100, cumulative: 300,
      cumulativeCurrency: 'MAD',
    }
    for (const code of APPROVAL_REASON_CODES) {
      // Real producers store only the relevant subset (sanitizer caps
      // at 12 keys); drop the two keys this code does not use.
      const params: Record<string, string | number> = { ...fullParams }
      if (code !== 'rental-refund') {
        delete params.cumulativeCurrency
      }
      if (code !== 'charge-voided') {
        delete params.context
      }
      for (const lang of ['en', 'fr', 'ar', 'es']) {
        const text = renderApprovalReasonText(lang, code, params, 'prose fallback')
        expect(text).not.toBe('prose fallback')
        expect(text).not.toMatch(/\{\w+\}/)
      }
    }
  })

  it('email HTML escapes quoted operator prose', () => {
    expect(escapeApprovalNotificationHtml('<script>alert("x")</script> & co'))
      .toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co')
  })

  it('wiring: producer and decide render per-recipient, prose untouched', () => {
    const producer = read('backend/src/utils/approvalProducer.ts')
    expect(producer).toContain('approvalCreatedNotification(approval, recipient.language, env.BASE_CURRENCY)')
    expect(producer).not.toContain('Approval requested: ${approval.subjectType}')
    const controller = read('backend/src/controllers/approvalController.ts')
    expect(controller).toContain('approvalDecidedNotification(')
    expect(controller).toContain("select('email language')")
    expect(controller).not.toContain("decider's note: ${approval.decisionReason}")
    // Audit prose storage is unchanged by this lane.
    expect(producer).toContain('reason: input.reason,')
    expect(controller).toContain('decisionUpdate.decisionReason = decisionReason')
  })
})
