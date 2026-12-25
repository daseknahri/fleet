import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

// Autopilot 2026-12-25 — client credit panel (overpaid credit granted
// at completion, applied to a later contract's rent).
const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Crédit client',
    BALANCE: 'Solde disponible : {amount} {currency}',
    AMOUNT: 'Montant à appliquer',
    APPLY: 'Appliquer au loyer',
    APPLIED: 'Crédit appliqué au loyer.',
    ALREADY_RECORDED: 'Déjà enregistré — rien n’a été enregistré deux fois.',
    EMPTY: 'Aucun crédit disponible pour ce client.',
  },
  en: {
    TITLE: 'Client credit',
    BALANCE: 'Available balance: {amount} {currency}',
    AMOUNT: 'Amount to apply',
    APPLY: 'Apply to rent',
    APPLIED: 'Credit applied to rent.',
    ALREADY_RECORDED: 'Already recorded — nothing recorded twice.',
    EMPTY: 'No credit available for this client.',
  },
  ar: {
    TITLE: 'رصيد العميل',
    BALANCE: 'الرصيد المتاح: {amount} {currency}',
    AMOUNT: 'المبلغ المراد تطبيقه',
    APPLY: 'تطبيق على الكراء',
    APPLIED: 'تم تطبيق الرصيد على الكراء.',
    ALREADY_RECORDED: 'مسجل من قبل — لم يُسجل شيء مرتين.',
    EMPTY: 'لا يوجد رصيد متاح لهذا العميل.',
  },
  es: {
    TITLE: 'Crédito del cliente',
    BALANCE: 'Saldo disponible: {amount} {currency}',
    AMOUNT: 'Importe a aplicar',
    APPLY: 'Aplicar al alquiler',
    APPLIED: 'Crédito aplicado al alquiler.',
    ALREADY_RECORDED: 'Ya registrado: nada se registró dos veces.',
    EMPTY: 'Sin crédito disponible para este cliente.',
  },
})

langHelper.setLanguage(strings)
export { strings }
