import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

// R15 — shared confirm dialog + record-payment feedback (fr/en/ar/es).
const strings = new LocalizedStrings({
  en: {
    CONFIRM: 'Confirm', CANCEL: 'Cancel', REASON_REQUIRED: 'Reason (required, at least 3 characters)',
    WORKING: 'Working…', TIMEOUT_CHECK: 'The request timed out. Check whether it was recorded before retrying — do not submit it twice.',
    RECORD_PAYMENT: 'Record payment', PAYMENT_RECORDED: 'Payment recorded: {amount} for booking {reference}.',
    AMOUNT_INVALID: 'Enter an amount greater than zero, no more than the remaining {remaining}.',
    REMAINING: 'Remaining for this purpose: {amount}', BOOKING: 'Booking',
    SUCCESS_GENERIC: 'Done.', RETRY: 'Retry', LOAD_FAILED_RETRY: 'This could not be loaded. Check the connection, then retry.',
  },
  fr: {
    CONFIRM: 'Confirmer', CANCEL: 'Annuler', REASON_REQUIRED: 'Motif (obligatoire, 3 caractères minimum)',
    WORKING: 'En cours…', TIMEOUT_CHECK: 'La demande a expiré. Vérifiez si elle a été enregistrée avant de réessayer — ne la soumettez pas deux fois.',
    RECORD_PAYMENT: 'Enregistrer un paiement', PAYMENT_RECORDED: 'Paiement enregistré : {amount} pour la réservation {reference}.',
    AMOUNT_INVALID: 'Saisissez un montant supérieur à zéro, sans dépasser le reste de {remaining}.',
    REMAINING: 'Reste pour ce motif : {amount}', BOOKING: 'Réservation',
    SUCCESS_GENERIC: 'Terminé.', RETRY: 'Réessayer', LOAD_FAILED_RETRY: 'Chargement impossible. Vérifiez la connexion, puis réessayez.',
  },
  ar: {
    CONFIRM: 'تأكيد', CANCEL: 'إلغاء', REASON_REQUIRED: 'السبب (إلزامي، 3 أحرف على الأقل)',
    WORKING: 'جارٍ التنفيذ…', TIMEOUT_CHECK: 'انتهت مهلة الطلب. تحقق مما إذا كان قد سُجّل قبل إعادة المحاولة — لا ترسله مرتين.',
    RECORD_PAYMENT: 'تسجيل دفعة', PAYMENT_RECORDED: 'تم تسجيل الدفعة: {amount} للحجز {reference}.',
    AMOUNT_INVALID: 'أدخل مبلغاً أكبر من الصفر، لا يتجاوز المتبقي {remaining}.',
    REMAINING: 'المتبقي لهذا الغرض: {amount}', BOOKING: 'الحجز',
    SUCCESS_GENERIC: 'تم.', RETRY: 'إعادة المحاولة', LOAD_FAILED_RETRY: 'تعذر التحميل. تحقق من الاتصال ثم أعد المحاولة.',
  },
  es: {
    CONFIRM: 'Confirmar', CANCEL: 'Cancelar', REASON_REQUIRED: 'Motivo (obligatorio, al menos 3 caracteres)',
    WORKING: 'Procesando…', TIMEOUT_CHECK: 'La solicitud agotó el tiempo. Compruebe si se registró antes de reintentar: no la envíe dos veces.',
    RECORD_PAYMENT: 'Registrar pago', PAYMENT_RECORDED: 'Pago registrado: {amount} para la reserva {reference}.',
    AMOUNT_INVALID: 'Introduzca un importe mayor que cero, sin superar el resto de {remaining}.',
    REMAINING: 'Resto para este concepto: {amount}', BOOKING: 'Reserva',
    SUCCESS_GENERIC: 'Hecho.', RETRY: 'Reintentar', LOAD_FAILED_RETRY: 'No se pudo cargar. Compruebe la conexión y reinténtelo.',
  },
})

langHelper.setLanguage(strings)
export { strings }
