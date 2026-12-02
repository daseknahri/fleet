import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    TOTAL: 'Total :',
    BALANCE_DUE_AT_PICKUP: 'Montant dû à la prise en charge : {amount}',
    BALANCE_NOTHING_DUE: 'Rien à payer à la prise en charge — entièrement payé.', INVOICE_VIEW: 'Voir / télécharger la facture (PDF)', INVOICE_PENDING: 'Votre facture sera disponible ici une fois émise.',
    HOLD_EXPIRES: 'Confirmer et payer avant le',
    PAY_BALANCE: 'Payer le solde en ligne',
    PAY_BALANCE_PAY: 'Payer {amount}',
    PAY_BALANCE_SUCCESS: 'Solde payé — merci.',
    PAY_BALANCE_FAILED: 'Le paiement en ligne a échoué. Vous pouvez toujours payer au comptoir.',
  },
  en: {
    TOTAL: 'Total:',
    BALANCE_DUE_AT_PICKUP: 'Amount due at pickup: {amount}',
    BALANCE_NOTHING_DUE: 'Nothing due at pickup — fully paid.', INVOICE_VIEW: 'View / download invoice (PDF)', INVOICE_PENDING: 'Your invoice will be available here once it is issued.',
    HOLD_EXPIRES: 'Confirm and pay before',
    PAY_BALANCE: 'Pay the balance online',
    PAY_BALANCE_PAY: 'Pay {amount}',
    PAY_BALANCE_SUCCESS: 'Balance paid — thank you.',
    PAY_BALANCE_FAILED: 'The online payment failed. You can still pay at the counter.',
  },
  ar: {
    TOTAL: 'المجموع:',
    BALANCE_DUE_AT_PICKUP: 'المبلغ المستحق عند الاستلام: {amount}',
    BALANCE_NOTHING_DUE: 'لا شيء مستحق عند الاستلام — مدفوع بالكامل.', INVOICE_VIEW: 'عرض / تنزيل الفاتورة (PDF)', INVOICE_PENDING: 'ستكون فاتورتك متاحة هنا بمجرد إصدارها.',
    HOLD_EXPIRES: 'أكّد وادفع قبل',
    PAY_BALANCE: 'ادفع الرصيد عبر الإنترنت',
    PAY_BALANCE_PAY: 'ادفع {amount}',
    PAY_BALANCE_SUCCESS: 'تم دفع الرصيد — شكرًا.',
    PAY_BALANCE_FAILED: 'فشل الدفع عبر الإنترنت. لا يزال بإمكانك الدفع عند الكاونتر.',
  },
  es: {
    TOTAL: 'Total:',
    BALANCE_DUE_AT_PICKUP: 'Importe a pagar al recoger: {amount}',
    BALANCE_NOTHING_DUE: 'Nada que pagar al recoger — totalmente pagado.', INVOICE_VIEW: 'Ver / descargar la factura (PDF)', INVOICE_PENDING: 'Su factura estará disponible aquí una vez emitida.',
    HOLD_EXPIRES: 'Confirme y pague antes del',
    PAY_BALANCE: 'Pagar el saldo en línea',
    PAY_BALANCE_PAY: 'Pagar {amount}',
    PAY_BALANCE_SUCCESS: 'Saldo pagado — gracias.',
    PAY_BALANCE_FAILED: 'El pago en línea falló. Aún puede pagar en el mostrador.'
  },
})

langHelper.setLanguage(strings)
export { strings }
