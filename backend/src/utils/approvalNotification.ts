import { escapeHtml } from './emailHtml'
import {
  ApprovalReasonCode,
  ApprovalReasonParams,
  decisionReasonCodeForNote,
  isApprovalReasonCode,
  sanitizeApprovalReasonParams,
} from './approvalPolicy'

/**
 * R23 (gap-hunt #3) - approval notifications in the recipient's
 * language. The queue localized in R21 (reasonCode + reasonParams
 * beside the English audit prose), but the create/decision
 * notifications still hardcoded English subject/body and quoted the
 * audit prose, so an Arabic owner got an Arabic queue and an English
 * email about the same request.
 *
 * The reason templates below mirror the admin queue strings
 * (admin/src/lang/approvals.ts REASON_* / DECISION_* / TYPE_* /
 * CHARGE_TYPE_* / CONTEXT_*) so the email and the queue say the same
 * sentence. The stored `reason` / `decisionReason` prose is never
 * rewritten: it stays the audit text and the fallback for manual or
 * legacy rows without a code (known English decision stamps still
 * localize from the prose, exactly like the queue; params were never
 * stored for legacy rows, so nothing is reconstructed beyond that).
 * Operator notes (params.note, manual prose) are the operator's own
 * words and are never translated.
 */

export type ApprovalNotificationLocale = 'en' | 'fr' | 'ar' | 'es'

export interface ApprovalNotificationText {
  subject: string
  body: string
  openLabel: string
}

interface LocaleStrings {
  // `money` is the pre-formatted, locale-grouped amount+currency
  // (R26: Intl.NumberFormat per recipient locale, bidi-isolated in
  // Arabic) - templates never interpolate a raw number again.
  createdSubject: (type: string, money: string) => string
  createdBody: (type: string, money: string, reason: string) => string
  decidedSubject: (approved: boolean, type: string, money: string) => string
  decidedBody: (approved: boolean, type: string, money: string, note: string) => string
  openLabel: string
  selfApprovedLabel: string
  topUp: string
  unconvertible: string
  subjectTypes: Record<string, string>
  chargeTypes: Record<string, string>
  contexts: Record<string, string>
  reasons: Record<ApprovalReasonCode, string>
}

const STRINGS: Record<ApprovalNotificationLocale, LocaleStrings> = {
  en: {
    createdSubject: (type, money) => `Approval requested: ${type} ${money}`,
    createdBody: (type, money, reason) => `An approval request (${type}) for ${money} is waiting in /approbations${reason ? ` — request reason: ${reason}` : ''}.`,
    decidedSubject: (approved, type, money) => `Approval ${approved ? 'approved' : 'rejected'}: ${type} ${money}`,
    decidedBody: (approved, type, money, note) => `Your approval request (${type}) for ${money} was ${approved ? 'approved' : 'rejected'}${note ? ` — decider's note: ${note}` : ''}.`,
    openLabel: 'Open /approbations',
    selfApprovedLabel: 'Self-approved by owner',
    topUp: 'Top-up: already approved {topUpApprovedAmount} {topUpApprovedCurrency}, shortfall {topUpShortfallAmount} {topUpShortfallCurrency}.',
    unconvertible: 'The approved amount could not be converted (no exchange rate).',
    subjectTypes: {
      invoice: 'Invoice',
      'contract-charge': 'Contract charge',
      'rental-payment': 'Refund (manual payment)',
      booking: 'Price override / discount',
      'cash-session-close': 'Cash session close',
      'booking-cancel': 'Booking cancellation',
      'cash-movement': 'Cash movement',
      'invoice-void': 'Invoice void',
      'quote-convert': 'Quote conversion',
      'contract-overpaid-keep': 'Keep overpayment',
      'contract-close-balance': 'Close with balance',
    },
    chargeTypes: {
      damage: 'damage', fee: 'fee', extraKm: 'extra km',
      fuel: 'fuel', wash: 'wash', fine: 'fine',
    },
    contexts: {
      'staff cancellation': 'staff cancellation',
      'no-show': 'no-show',
      'status flip': 'status change',
    },
    reasons: {
      'booking-cancel-refund': 'Staff cancellation of booking {reference}: refund {amount} {currency}.',
      'booking-cancel-keep': 'Staff cancellation of booking {reference}: keep {amount} {currency} beyond the free-cancellation allowance.',
      'booking-noshow': 'No-show of booking {reference}: refund {refundAmount} {currency} and keep {keepAmount} {currency} of the deposit toward the first day.',
      'cash-movement-out': 'Manual cash-out of {amount} {currency}.',
      'cash-session-discrepancy': 'Cash session closing discrepancy of {amount} {currency} needs owner/manager approval.',
      'contract-charge': 'Contract charge ({chargeType}) of {amount} {currency}.',
      'contract-overpaid-keep': 'Keep overpayment of {amount} {currency} on contract {reference}.',
      'contract-close-balance': 'Close contract {reference} with outstanding balance {amount} {currency}.',
      'invoice-issued': 'Invoice of {amount} {currency} issued.',
      'invoice-void': 'Void invoice {number}: total {amount} {currency}.',
      'invoice-payment': 'Record payment on invoice {number}: total {amount} {currency}.',
      'quote-convert': 'Quote {number} total {quoteTotal} {currency} differs from booking total {bookingTotal} {currency} by {diff} {currency} on conversion.',
      'rental-refund': 'Manual refund {amount} {currency} (cumulative refunds {cumulative} {cumulativeCurrency}).',
      'rental-reversal': 'Reversal of {amount} {currency} (cumulative refunds {cumulative} MAD).',
      'owner-self-approval': 'Owner self-approval.',
      'charge-recovered': 'Recovered after rejection.',
      'charge-auto-approved': 'Auto-approved: owner/manager creator.',
      'charge-voided': 'Voided by {context} of booking {reference}; charge never settled.',
      'damage-hold-released': 'Damage hold released.',
    },
  },
  fr: {
    createdSubject: (type, money) => `Approbation demandée : ${type} ${money}`,
    createdBody: (type, money, reason) => `Une demande d’approbation (${type}) de ${money} est en attente dans /approbations${reason ? ` — motif de la demande : ${reason}` : ''}.`,
    decidedSubject: (approved, type, money) => `Approbation ${approved ? 'approuvée' : 'rejetée'} : ${type} ${money}`,
    decidedBody: (approved, type, money, note) => `Votre demande d’approbation (${type}) de ${money} a été ${approved ? 'approuvée' : 'rejetée'}${note ? ` — note du décideur : ${note}` : ''}.`,
    openLabel: 'Ouvrir /approbations',
    selfApprovedLabel: 'Auto-approuvé par le propriétaire',
    topUp: 'Complément : déjà approuvé {topUpApprovedAmount} {topUpApprovedCurrency}, manque {topUpShortfallAmount} {topUpShortfallCurrency}.',
    unconvertible: 'Le montant approuvé n’a pas pu être converti (aucun taux de change).',
    subjectTypes: {
      invoice: 'Facture',
      'contract-charge': 'Frais de contrat',
      'rental-payment': 'Remboursement (paiement manuel)',
      booking: 'Dérogation de prix / remise',
      'cash-session-close': 'Clôture de session de caisse',
      'booking-cancel': 'Annulation de réservation',
      'cash-movement': 'Mouvement de caisse',
      'invoice-void': 'Annulation de facture',
      'quote-convert': 'Conversion de devis',
      'contract-overpaid-keep': 'Conservation du trop-perçu',
      'contract-close-balance': 'Clôture avec solde',
    },
    chargeTypes: {
      damage: 'dommages', fee: 'frais', extraKm: 'km supplémentaires',
      fuel: 'carburant', wash: 'lavage', fine: 'amende',
    },
    contexts: {
      'staff cancellation': 'l’annulation par l’équipe',
      'no-show': 'la non-présentation',
      'status flip': 'le changement de statut',
    },
    reasons: {
      'booking-cancel-refund': 'Annulation par l’équipe de la réservation {reference} : remboursement de {amount} {currency}.',
      'booking-cancel-keep': 'Annulation par l’équipe de la réservation {reference} : conservation de {amount} {currency} au-delà du délai d’annulation gratuite.',
      'booking-noshow': 'Non-présentation pour la réservation {reference} : remboursement de {refundAmount} {currency} et conservation de {keepAmount} {currency} de la caution pour le premier jour.',
      'cash-movement-out': 'Sortie de caisse manuelle de {amount} {currency}.',
      'cash-session-discrepancy': 'Écart de clôture de session de caisse de {amount} {currency} : approbation du propriétaire ou du responsable requise.',
      'contract-charge': 'Frais de contrat ({chargeType}) de {amount} {currency}.',
      'contract-overpaid-keep': 'Conservation du trop-perçu de {amount} {currency} sur le contrat {reference}.',
      'contract-close-balance': 'Clôture du contrat {reference} avec un solde restant de {amount} {currency}.',
      'invoice-issued': 'Facture de {amount} {currency} émise.',
      'invoice-void': 'Annulation de la facture {number} : total {amount} {currency}.',
      'invoice-payment': 'Enregistrement d’un paiement sur la facture {number} : total {amount} {currency}.',
      'quote-convert': 'Le total du devis {number} ({quoteTotal} {currency}) diffère du total de la réservation ({bookingTotal} {currency}) de {diff} {currency} lors de la conversion.',
      'rental-refund': 'Remboursement manuel de {amount} {currency} (remboursements cumulés {cumulative} {cumulativeCurrency}).',
      'rental-reversal': 'Annulation d’un encaissement de {amount} {currency} (remboursements cumulés {cumulative} MAD).',
      'owner-self-approval': 'Auto-approbation du propriétaire.',
      'charge-recovered': 'Récupéré après rejet.',
      'charge-auto-approved': 'Auto-approuvé : créé par le propriétaire ou le responsable.',
      'charge-voided': 'Annulé par {context} de la réservation {reference} ; frais jamais réglés.',
      'damage-hold-released': 'Retenue pour dommages libérée.',
    },
  },
  ar: {
    createdSubject: (type, money) => `طلب موافقة: ${type} ${money}`,
    createdBody: (type, money, reason) => `طلب موافقة (${type}) بقيمة ${money} بانتظار القرار في /approbations${reason ? ` — سبب الطلب: ${reason}` : ''}.`,
    decidedSubject: (approved, type, money) => `${approved ? 'تمت الموافقة على الطلب' : 'تم رفض طلب الموافقة'}: ${type} ${money}`,
    decidedBody: (approved, type, money, note) => `${approved ? 'تمت الموافقة على' : 'تم رفض'} طلب الموافقة (${type}) بقيمة ${money}${note ? ` — ملاحظة صاحب القرار: ${note}` : ''}.`,
    openLabel: 'فتح /approbations',
    selfApprovedLabel: 'موافقة ذاتية من المالك',
    topUp: 'طلب تكميلي: تمت الموافقة سابقًا على {topUpApprovedAmount} {topUpApprovedCurrency}، والنقص {topUpShortfallAmount} {topUpShortfallCurrency}.',
    unconvertible: 'تعذّر تحويل المبلغ المعتمد (لا يوجد سعر صرف).',
    subjectTypes: {
      invoice: 'فاتورة',
      'contract-charge': 'رسوم العقد',
      'rental-payment': 'استرداد (دفعة يدوية)',
      booking: 'تجاوز السعر / خصم',
      'cash-session-close': 'إغلاق جلسة الصندوق',
      'booking-cancel': 'إلغاء الحجز',
      'cash-movement': 'حركة صندوق',
      'invoice-void': 'إلغاء فاتورة',
      'quote-convert': 'تحويل عرض سعر',
      'contract-overpaid-keep': 'الاحتفاظ بالمبلغ الزائد',
      'contract-close-balance': 'إغلاق مع رصيد متبقٍ',
    },
    chargeTypes: {
      damage: 'أضرار', fee: 'رسوم', extraKm: 'كيلومترات إضافية',
      fuel: 'وقود', wash: 'غسيل', fine: 'غرامة',
    },
    contexts: {
      'staff cancellation': 'إلغاء الفريق',
      'no-show': 'عدم الحضور',
      'status flip': 'تغيير الحالة',
    },
    reasons: {
      'booking-cancel-refund': 'إلغاء الحجز {reference} من طرف الفريق: استرداد {amount} {currency}.',
      'booking-cancel-keep': 'إلغاء الحجز {reference} من طرف الفريق: الاحتفاظ بـ {amount} {currency} بعد مهلة الإلغاء المجاني.',
      'booking-noshow': 'عدم الحضور للحجز {reference}: استرداد {refundAmount} {currency} والاحتفاظ بـ {keepAmount} {currency} من مبلغ الضمان مقابل اليوم الأول.',
      'cash-movement-out': 'إخراج نقدي يدوي بقيمة {amount} {currency}.',
      'cash-session-discrepancy': 'فرق إغلاق جلسة الصندوق بقيمة {amount} {currency} يحتاج إلى موافقة المالك أو المدير.',
      'contract-charge': 'رسوم عقد ({chargeType}) بقيمة {amount} {currency}.',
      'contract-overpaid-keep': 'الاحتفاظ بالمبلغ الزائد {amount} {currency} في العقد {reference}.',
      'contract-close-balance': 'إغلاق العقد {reference} مع رصيد متبقٍ قدره {amount} {currency}.',
      'invoice-issued': 'تم إصدار فاتورة بقيمة {amount} {currency}.',
      'invoice-void': 'إلغاء الفاتورة {number}: المجموع {amount} {currency}.',
      'invoice-payment': 'تسجيل دفعة على الفاتورة {number}: المجموع {amount} {currency}.',
      'quote-convert': 'مجموع عرض السعر {number} وهو {quoteTotal} {currency} يختلف عن مجموع الحجز {bookingTotal} {currency} بمقدار {diff} {currency} عند التحويل.',
      'rental-refund': 'استرداد يدوي بقيمة {amount} {currency} (مجموع الاستردادات {cumulative} {cumulativeCurrency}).',
      'rental-reversal': 'عكس مبلغ {amount} {currency} (مجموع الاستردادات {cumulative} MAD).',
      'owner-self-approval': 'موافقة ذاتية من المالك.',
      'charge-recovered': 'تمت الاستعادة بعد الرفض.',
      'charge-auto-approved': 'موافقة تلقائية: أنشأها المالك أو المدير.',
      'charge-voided': 'أُلغيت بسبب {context} للحجز {reference}؛ لم تُسوَّ الرسوم أبدًا.',
      'damage-hold-released': 'تم تحرير مبلغ الضمان المحتجَز للأضرار.',
    },
  },
  es: {
    createdSubject: (type, money) => `Aprobación solicitada: ${type} ${money}`,
    createdBody: (type, money, reason) => `Una solicitud de aprobación (${type}) de ${money} está esperando en /approbations${reason ? ` — motivo de la solicitud: ${reason}` : ''}.`,
    decidedSubject: (approved, type, money) => `Aprobación ${approved ? 'aprobada' : 'rechazada'}: ${type} ${money}`,
    decidedBody: (approved, type, money, note) => `Su solicitud de aprobación (${type}) de ${money} fue ${approved ? 'aprobada' : 'rechazada'}${note ? ` — nota de quien decidió: ${note}` : ''}.`,
    openLabel: 'Abrir /approbations',
    selfApprovedLabel: 'Autoaprobado por el propietario',
    topUp: 'Complemento: ya aprobado {topUpApprovedAmount} {topUpApprovedCurrency}, falta {topUpShortfallAmount} {topUpShortfallCurrency}.',
    unconvertible: 'El importe aprobado no pudo convertirse (sin tipo de cambio).',
    subjectTypes: {
      invoice: 'Factura',
      'contract-charge': 'Cargo de contrato',
      'rental-payment': 'Reembolso (pago manual)',
      booking: 'Precio especial / descuento',
      'cash-session-close': 'Cierre de sesión de caja',
      'booking-cancel': 'Cancelación de reserva',
      'cash-movement': 'Movimiento de caja',
      'invoice-void': 'Anulación de factura',
      'quote-convert': 'Conversión de presupuesto',
      'contract-overpaid-keep': 'Conservar el exceso',
      'contract-close-balance': 'Cierre con saldo',
    },
    chargeTypes: {
      damage: 'daños', fee: 'cargo', extraKm: 'km extra',
      fuel: 'combustible', wash: 'lavado', fine: 'multa',
    },
    contexts: {
      'staff cancellation': 'la cancelación del equipo',
      'no-show': 'la no presentación',
      'status flip': 'el cambio de estado',
    },
    reasons: {
      'booking-cancel-refund': 'Cancelación por el equipo de la reserva {reference}: reembolso de {amount} {currency}.',
      'booking-cancel-keep': 'Cancelación por el equipo de la reserva {reference}: se conservan {amount} {currency} más allá del plazo de cancelación gratuita.',
      'booking-noshow': 'No presentación en la reserva {reference}: reembolso de {refundAmount} {currency} y conservación de {keepAmount} {currency} de la fianza por el primer día.',
      'cash-movement-out': 'Salida manual de caja de {amount} {currency}.',
      'cash-session-discrepancy': 'La diferencia de cierre de sesión de caja de {amount} {currency} necesita la aprobación del propietario o gerente.',
      'contract-charge': 'Cargo de contrato ({chargeType}) de {amount} {currency}.',
      'contract-overpaid-keep': 'Conservar el exceso de {amount} {currency} en el contrato {reference}.',
      'contract-close-balance': 'Cerrar el contrato {reference} con saldo pendiente de {amount} {currency}.',
      'invoice-issued': 'Factura de {amount} {currency} emitida.',
      'invoice-void': 'Anular la factura {number}: total {amount} {currency}.',
      'invoice-payment': 'Registrar pago en la factura {number}: total {amount} {currency}.',
      'quote-convert': 'El total del presupuesto {number} ({quoteTotal} {currency}) difiere del total de la reserva ({bookingTotal} {currency}) en {diff} {currency} al convertirlo.',
      'rental-refund': 'Reembolso manual de {amount} {currency} (reembolsos acumulados {cumulative} {cumulativeCurrency}).',
      'rental-reversal': 'Reversión de {amount} {currency} (reembolsos acumulados {cumulative} MAD).',
      'owner-self-approval': 'Autoaprobación del propietario.',
      'charge-recovered': 'Recuperado tras el rechazo.',
      'charge-auto-approved': 'Autoaprobado: creado por el propietario o gerente.',
      'charge-voided': 'Anulado por {context} de la reserva {reference}; cargo nunca liquidado.',
      'damage-hold-released': 'Retención por daños liberada.',
    },
  },
}

/**
 * Recipient language (User.language) to a supported locale. Missing
 * or unsupported values fall back to French, the product default
 * (BC_DEFAULT_LANGUAGE defaults to 'fr' in env.config and in the
 * provisioning pack), never silently to English.
 */
export const approvalNotificationLocale = (language?: string | null): ApprovalNotificationLocale => {
  const code = (language || '').trim().toLowerCase().slice(0, 2)
  return code === 'en' || code === 'fr' || code === 'ar' || code === 'es' ? code : 'fr'
}

// R26 (R25 residual #2) - amount grouping + bidi isolation. Locale
// tags mirror the admin uiLocale() map (admin/src/utils/format.ts)
// so the email/in-app text groups exactly like the queue the
// recipient opens: fr-MA/ar-MA/es-ES 12.000,50, en-GB 12,000.50.
// Fraction digits are currency-aware (MAD/EUR 2, JPY 0, KWD 3),
// matching the admin 2dp money rule for the currencies GA trades in.
// Arabic wording is unchanged; only formatting moves (native
// Arabic wording check still owed, as before).
const LOCALE_TAGS: Record<ApprovalNotificationLocale, string> = {
  en: 'en-GB',
  fr: 'fr-MA',
  ar: 'ar-MA',
  es: 'es-ES',
}

const LRI = '\u2066'
const FSI = '\u2068'
const PDI = '\u2069'

// Known-LTR inserts (amount+currency, /approbations) get an LTR
// isolate inside Arabic sentences so punctuation/amount order
// cannot scramble; other locales stay byte-clean apart from the
// grouped amount. First-strong isolate for operator/reference
// text whose own direction is unknown (an Arabic note keeps its
// order, a Latin reference keeps its).
const isolateLtr = (locale: ApprovalNotificationLocale, text: string): string => (
  locale === 'ar' ? `${LRI}${text}${PDI}` : text
)
const isolateFsi = (locale: ApprovalNotificationLocale, text: string): string => (
  locale === 'ar' ? `${FSI}${text}${PDI}` : text
)
const isolateApprovalsPath = (locale: ApprovalNotificationLocale, text: string): string => (
  locale === 'ar' ? text.split('/approbations').join(`${LRI}/approbations${PDI}`) : text
)

const currencyFractionDigits = (currency: string): number => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency.trim().toUpperCase() })
      .resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

export const formatApprovalMoney = (
  locale: ApprovalNotificationLocale,
  amount: number,
  currency: string,
): string => {
  const digits = currencyFractionDigits(currency)
  const grouped = new Intl.NumberFormat(LOCALE_TAGS[locale], {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number.isFinite(amount) ? amount : 0)
  return isolateLtr(locale, `${grouped} ${currency}`)
}

/**
 * R27 (gap-hunt #4) - grouped amount for the shared notification
 * templates: same locale tags as approval money, but fraction
 * digits only as needed (300 stays "300", 12000.5 groups to
 * "12,000.5" / "12.000,5") so en/fr/es text changes by grouping
 * alone. Currency caps the fraction (JPY 0, KWD 3, default 2).
 * No isolate/currency suffix here: the template renders
 * `${amount} ${currency}` and isolates the pair for Arabic.
 */
export const formatGroupedAmount = (
  locale: ApprovalNotificationLocale,
  amount: number,
  currency?: string,
): string => new Intl.NumberFormat(LOCALE_TAGS[locale], {
  minimumFractionDigits: 0,
  maximumFractionDigits: currency ? currencyFractionDigits(currency) : 2,
}).format(Number.isFinite(amount) ? amount : 0)

// Same id scrub as the admin queue: producer prose repeats the raw
// subject ObjectId; the short id is the identifier operators use.
const scrubIds = (text: string): string => text.replace(/\b[0-9a-f]{24}\b/g, (id) => id.slice(-8).toUpperCase())

// Reason-param keys that carry money. Only these are number-
// formatted; a reference/invoice number must never gain grouping.
const AMOUNT_PARAM_KEYS: ReadonlySet<string> = new Set([
  'amount', 'refundAmount', 'keepAmount', 'quoteTotal', 'bookingTotal',
  'diff', 'cumulative', 'topUpApprovedAmount', 'topUpShortfallAmount',
])
// Identifier params isolated (first-strong) inside Arabic text.
const REFERENCE_PARAM_KEYS: ReadonlySet<string> = new Set(['reference', 'number'])

const fillTemplate = (
  locale: ApprovalNotificationLocale,
  strings: LocaleStrings,
  template: string,
  params: ApprovalReasonParams,
): string | null => {
  let missing = false
  // "{amount} {currency}" (and the literal-MAD reversal template)
  // fill as ONE money unit so grouping + the Arabic isolate wrap
  // amount and currency together, never amount alone.
  const paired = template
    .replace(/\{(\w+)\} \{(\w*[Cc]urrency)\}/g, '{$1|$2}')
    .replace(/\{(\w+)\} MAD\b/g, '{$1|MAD}')
  const filled = paired.replace(/\{([\w|]+)\}/g, (_match, key: string) => {
    if (key.includes('|')) {
      const [amountKey, currencyKey] = key.split('|')
      const amount = params[amountKey]
      const currency = currencyKey === 'MAD' ? 'MAD' : params[currencyKey]
      if (amount === undefined || amount === '' || currency === undefined || currency === '') {
        missing = true
        return ''
      }
      const numeric = Number(amount)
      return Number.isFinite(numeric)
        ? formatApprovalMoney(locale, numeric, String(currency))
        : isolateLtr(locale, `${String(amount)} ${String(currency)}`)
    }
    const value = params[key]
    if (value === undefined || value === '') {
      missing = true
      return ''
    }
    if (key === 'chargeType') {
      return strings.chargeTypes[String(value)] || String(value)
    }
    if (key === 'context') {
      return strings.contexts[String(value)] || String(value)
    }
    if (AMOUNT_PARAM_KEYS.has(key) && Number.isFinite(Number(value))) {
      const digits = 2
      return isolateLtr(locale, new Intl.NumberFormat(LOCALE_TAGS[locale], {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(Number(value)))
    }
    if (REFERENCE_PARAM_KEYS.has(key) || /[Cc]urrency$/.test(key)) {
      return isolateFsi(locale, String(value))
    }
    return String(value)
  })
  return missing ? null : filled
}

const renderCodedReason = (
  locale: ApprovalNotificationLocale,
  strings: LocaleStrings,
  code: ApprovalReasonCode,
  rawParams?: ApprovalReasonParams | Record<string, unknown> | null,
): string | null => {
  const params = sanitizeApprovalReasonParams(rawParams as ApprovalReasonParams | undefined) || {}
  const filled = fillTemplate(locale, strings, strings.reasons[code], params)
  if (!filled) {
    return null
  }
  const parts = [filled]
  if (params.topUpApprovedAmount !== undefined) {
    const topUp = fillTemplate(locale, strings, strings.topUp, params)
    if (topUp) {
      parts.push(topUp)
    }
  }
  if (params.unconvertible) {
    parts.push(strings.unconvertible)
  }
  if (params.selfApproved) {
    parts.push(strings.selfApprovedLabel)
  }
  const note = typeof params.note === 'string' ? params.note.trim() : ''
  if (note) {
    parts.push(isolateFsi(locale, scrubIds(note)))
  }
  return parts.join(' ')
}

/**
 * Render a stored reason for a notification: localized template from
 * the code when present and fillable, localized legacy decision
 * stamp when the prose is a known stamp, otherwise the prose itself
 * (manual operator words / legacy rows - never fabricated, never
 * half-filled). Mirrors the admin queue's renderReason.
 */
export const renderApprovalReasonText = (
  language: string | null | undefined,
  code: string | null | undefined,
  params: ApprovalReasonParams | Record<string, unknown> | null | undefined,
  prose: string | null | undefined,
): string => {
  const locale = approvalNotificationLocale(language)
  const strings = STRINGS[locale]
  if (isApprovalReasonCode(code)) {
    const rendered = renderCodedReason(locale, strings, code, params)
    if (rendered) {
      return rendered
    }
  }
  const text = (prose || '').trim()
  if (!text) {
    return ''
  }
  const stamp = decisionReasonCodeForNote(text)
  if (stamp) {
    const rendered = renderCodedReason(locale, strings, stamp.code, stamp.params)
    if (rendered) {
      return rendered
    }
  }
  if (text === 'Damage hold released' || text.startsWith('Damage hold released ')) {
    const rest = text.slice('Damage hold released'.length).trim()
    const rendered = renderCodedReason(locale, strings, 'damage-hold-released', rest ? { note: rest } : undefined)
    if (rendered) {
      return rendered
    }
  }
  return isolateFsi(locale, scrubIds(text))
}

export interface ApprovalNotificationInput {
  subjectType: string
  amount?: number | null
  currency?: string | null
  reason?: string | null
  reasonCode?: string | null
  reasonParams?: ApprovalReasonParams | Record<string, unknown> | null
  decisionReason?: string | null
  decisionReasonCode?: string | null
  decisionReasonParams?: ApprovalReasonParams | Record<string, unknown> | null
}

const subjectTypeLabel = (strings: LocaleStrings, subjectType: string): string => (
  strings.subjectTypes[subjectType] || subjectType
)

/** Create fan-out text (Owner/Manager recipients), per recipient. */
export const approvalCreatedNotification = (
  approval: ApprovalNotificationInput,
  language: string | null | undefined,
  fallbackCurrency: string,
): ApprovalNotificationText => {
  const locale = approvalNotificationLocale(language)
  const strings = STRINGS[locale]
  const amount = approval.amount ?? 0
  const currency = approval.currency || fallbackCurrency
  const type = subjectTypeLabel(strings, approval.subjectType)
  const reason = renderApprovalReasonText(language, approval.reasonCode, approval.reasonParams, approval.reason)
  const money = formatApprovalMoney(locale, amount, currency)
  return {
    subject: strings.createdSubject(type, money),
    body: isolateApprovalsPath(locale, strings.createdBody(type, money, reason)),
    openLabel: isolateApprovalsPath(locale, strings.openLabel),
  }
}

/** Decision text for the requester, in the requester's language. */
export const approvalDecidedNotification = (
  approval: ApprovalNotificationInput,
  approved: boolean,
  language: string | null | undefined,
  fallbackCurrency: string,
): ApprovalNotificationText => {
  const locale = approvalNotificationLocale(language)
  const strings = STRINGS[locale]
  const amount = approval.amount ?? 0
  const currency = approval.currency || fallbackCurrency
  const type = subjectTypeLabel(strings, approval.subjectType)
  const note = renderApprovalReasonText(
    language,
    approval.decisionReasonCode,
    approval.decisionReasonParams,
    approval.decisionReason,
  )
  const money = formatApprovalMoney(locale, amount, currency)
  return {
    subject: strings.decidedSubject(approved, type, money),
    body: isolateApprovalsPath(locale, strings.decidedBody(approved, type, money, note)),
    openLabel: isolateApprovalsPath(locale, strings.openLabel),
  }
}

/**
 * Notification bodies quote operator prose; the email HTML must not
 * let that prose inject markup (the pre-R23 body was interpolated
 * raw). In-app text stays plain and unescaped.
 */
export const escapeApprovalNotificationHtml = escapeHtml
