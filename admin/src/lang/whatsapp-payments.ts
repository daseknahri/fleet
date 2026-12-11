import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

/**
 * WhatsApp payment flow — staff queue strings. Customers declare a
 * bank transfer sent with proof over WhatsApp; staff confirm receipt
 * (posts the payment, booking status follows the ledger) or reject it
 * as not received with a reason the customer sees.
 */
const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Paiements WhatsApp à confirmer',
    EMPTY: 'Aucune déclaration de virement WhatsApp en attente.',
    REFERENCE: 'Référence',
    DRIVER: 'Client',
    CAR: 'Voiture',
    PICKUP: 'Prise en charge',
    DECLARED: 'Déclaré le',
    AMOUNT: 'Montant déclaré',
    OUTSTANDING: 'Reste dû',
    CONFIRM: 'Confirmer la réception',
    REJECT: 'Non reçu',
    VIEW_BOOKING: 'Ouvrir la réservation',
    CONFIRM_TITLE: 'Confirmer la réception du virement',
    CONFIRM_BODY: 'Le virement de {amount} pour la réservation {reference} a bien été reçu ? Le paiement sera comptabilisé et la réservation mise à jour.',
    REJECT_TITLE: 'Virement non reçu',
    REJECT_REASON: 'Motif (obligatoire, visible par le client)',
    CONFIRMED: 'Paiement confirmé.',
    REJECTED: 'Déclaration rejetée — le client voit le motif.',
  },
  ar: {
    TITLE: 'مدفوعات واتساب بانتظار التأكيد',
    EMPTY: 'لا توجد تصريحات تحويل واتساب معلقة.',
    REFERENCE: 'المرجع',
    DRIVER: 'العميل',
    CAR: 'السيارة',
    PICKUP: 'الاستلام',
    DECLARED: 'تاريخ التصريح',
    AMOUNT: 'المبلغ المصرح به',
    OUTSTANDING: 'المتبقي',
    CONFIRM: 'تأكيد الاستلام',
    REJECT: 'غير مستلم',
    VIEW_BOOKING: 'فتح الحجز',
    CONFIRM_TITLE: 'تأكيد استلام التحويل',
    CONFIRM_BODY: 'هل تم استلام تحويل {amount} للحجز {reference} فعلاً؟ سيتم ترحيل الدفعة وتحديث الحجز.',
    REJECT_TITLE: 'التحويل غير مستلم',
    REJECT_REASON: 'السبب (إلزامي، يراه العميل)',
    CONFIRMED: 'تم تأكيد الدفعة.',
    REJECTED: 'تم رفض التصريح — العميل يرى السبب.',
  },
  en: {
    TITLE: 'WhatsApp payments to confirm',
    EMPTY: 'No WhatsApp transfer declarations waiting.',
    REFERENCE: 'Reference',
    DRIVER: 'Customer',
    CAR: 'Car',
    PICKUP: 'Pickup',
    DECLARED: 'Declared',
    AMOUNT: 'Declared amount',
    OUTSTANDING: 'Outstanding',
    CONFIRM: 'Confirm receipt',
    REJECT: 'Not received',
    VIEW_BOOKING: 'Open booking',
    CONFIRM_TITLE: 'Confirm the transfer was received',
    CONFIRM_BODY: 'Was the {amount} transfer for booking {reference} really received? The payment will post and the booking will update.',
    REJECT_TITLE: 'Transfer not received',
    REJECT_REASON: 'Reason (required, shown to the customer)',
    CONFIRMED: 'Payment confirmed.',
    REJECTED: 'Declaration rejected — the customer sees the reason.',
  },
  es: {
    TITLE: 'Pagos WhatsApp por confirmar',
    EMPTY: 'No hay declaraciones de transferencia WhatsApp en espera.',
    REFERENCE: 'Referencia',
    DRIVER: 'Cliente',
    CAR: 'Coche',
    PICKUP: 'Recogida',
    DECLARED: 'Declarado el',
    AMOUNT: 'Importe declarado',
    OUTSTANDING: 'Pendiente',
    CONFIRM: 'Confirmar recepción',
    REJECT: 'No recibido',
    VIEW_BOOKING: 'Abrir reserva',
    CONFIRM_TITLE: 'Confirmar la recepción de la transferencia',
    CONFIRM_BODY: '¿Se recibió realmente la transferencia de {amount} para la reserva {reference}? El pago se contabilizará y la reserva se actualizará.',
    REJECT_TITLE: 'Transferencia no recibida',
    REJECT_REASON: 'Motivo (obligatorio, visible para el cliente)',
    CONFIRMED: 'Pago confirmado.',
    REJECTED: 'Declaración rechazada: el cliente ve el motivo.',
  },
})

langHelper.setLanguage(strings)
export { strings }
