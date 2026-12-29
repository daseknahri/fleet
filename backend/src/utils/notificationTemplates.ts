import * as bookcarsTypes from ':bookcars-types'
import { formatGroupedAmount } from './approvalNotification'

/**
 * F8 / W5 N3 — notification templates. One key per notification kind,
 * rendered in the recipient's language (the agency owner's language;
 * the fan-out passes the owner's `language`). Plain-text subject +
 * body; the email sender wraps the body in the standard HTML shell,
 * in-app and push use the body as-is.
 *
 * Templates never invent content: every variable is a real record
 * value (car, driver, date, amount) computed by the caller.
 */

export type TemplateLocale = 'en' | 'fr' | 'ar' | 'es'

export type TemplateVars = Record<string, string | number | undefined>

export interface RenderedTemplate {
  subject: string
  body: string
}

type TemplateFn = (vars: TemplateVars) => RenderedTemplate

const templates: Record<bookcarsTypes.NotificationTemplateKey, Record<TemplateLocale, TemplateFn>> = {
  'auto.pickup': {
    en: (v) => ({ subject: `Pickup ${v.when}: ${v.car} — ${v.driver}`, body: `Pickup ${v.when} (${v.date}): ${v.car} for ${v.driver}.${v.delivery ? ` DELIVER TO CUSTOMER: ${v.delivery}.` : ''}` }),
    fr: (v) => ({ subject: `Prise en charge ${v.whenFr}: ${v.car} — ${v.driver}`, body: `Prise en charge ${v.whenFr} (${v.date}) : ${v.car} pour ${v.driver}.${v.delivery ? ` LIVRER AU CLIENT : ${v.delivery}.` : ''}` }),
    ar: (v) => ({ subject: `استلام ${v.whenAr}: ${v.car} — ${v.driver}`, body: `استلام ${v.whenAr} (${v.date}): ${v.car} للسائق ${v.driver}.${v.delivery ? ` التوصيل إلى الزبون: ${v.delivery}.` : ''}` }),
    es: (v) => ({ subject: `Recogida ${v.whenEs}: ${v.car} — ${v.driver}`, body: `Recogida ${v.whenEs} (${v.date}): ${v.car} para ${v.driver}.${v.delivery ? ` ENTREGAR AL CLIENTE: ${v.delivery}.` : ''}` }),
  },
  'auto.return': {
    // P0 2026-12-18 — return time, client phone and balance ride along.
    en: (v) => ({ subject: `Return ${v.when} ${v.time}: ${v.car} — ${v.driver}`, body: `Return ${v.when} (${v.date} ${v.time}): ${v.car} from ${v.driver}${v.phone ? ` (${v.phone})` : ''}. Balance to collect: ${v.amount} ${v.currency} (outstanding + deposit due).${v.collection ? ` COLLECT FROM CUSTOMER: ${v.collection}.` : ''}` }),
    fr: (v) => ({ subject: `Retour ${v.whenFr} ${v.time}: ${v.car} — ${v.driver}`, body: `Retour ${v.whenFr} (${v.date} ${v.time}) : ${v.car} de ${v.driver}${v.phone ? ` (${v.phone})` : ''}. Solde à encaisser : ${v.amount} ${v.currency} (impayé + caution due).${v.collection ? ` REPRENDRE CHEZ LE CLIENT : ${v.collection}.` : ''}` }),
    ar: (v) => ({ subject: `إرجاع ${v.whenAr} ${v.time}: ${v.car} — ${v.driver}`, body: `إرجاع ${v.whenAr} (${v.date} ${v.time}): ${v.car} من ${v.driver}${v.phone ? ` (${v.phone})` : ''}. المبلغ المستحق: ${v.amount} ${v.currency}.` }),
    es: (v) => ({ subject: `Devolución ${v.whenEs} ${v.time}: ${v.car} — ${v.driver}`, body: `Devolución ${v.whenEs} (${v.date} ${v.time}): ${v.car} de ${v.driver}${v.phone ? ` (${v.phone})` : ''}. Saldo a cobrar: ${v.amount} ${v.currency}.` }),
  },
  'auto.returnLate': {
    en: (v) => ({ subject: `LATE RETURN: ${v.car} — ${v.driver}`, body: `Car still out: ${v.car} from ${v.driver}${v.phone ? ` (${v.phone})` : ''}, due back ${v.date} ${v.time}. Balance to collect: ${v.amount} ${v.currency}. Call the client or extend/return now.` }),
    fr: (v) => ({ subject: `RETOUR EN RETARD : ${v.car} — ${v.driver}`, body: `Voiture toujours dehors : ${v.car} de ${v.driver}${v.phone ? ` (${v.phone})` : ''}, retour prévu ${v.date} ${v.time}. Solde à encaisser : ${v.amount} ${v.currency}. Appelez le client ou prolongez/récupérez maintenant.` }),
    ar: (v) => ({ subject: `إرجاع متأخر: ${v.car} — ${v.driver}`, body: `السيارة لم تُرجع بعد: ${v.car} من ${v.driver}${v.phone ? ` (${v.phone})` : ''}، موعد الإرجاع ${v.date} ${v.time}. المبلغ المستحق: ${v.amount} ${v.currency}.` }),
    es: (v) => ({ subject: `DEVOLUCIÓN TARDÍA: ${v.car} — ${v.driver}`, body: `Coche aún fuera: ${v.car} de ${v.driver}${v.phone ? ` (${v.phone})` : ''}, devolución prevista ${v.date} ${v.time}. Saldo a cobrar: ${v.amount} ${v.currency}.` }),
  },
  'auto.confirmedUnpaid': {
    // R13-LIFE-08 — `paymentDue` names the payment deadline when
    // set; `pastDue` flags a passed deadline (staff queue — the hold
    // stays on the confirmed-unpaid list until a human decides).
    en: (v) => ({ subject: `Confirmed but unpaid: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Confirmed reservation ${v.days} day(s) ago: ${v.car} for ${v.driver}, ${v.amount} ${v.currency} still outstanding (pickup ${v.date}).${v.paymentDue ? ` Payment due by ${v.paymentDue}.` : ''}${v.pastDue ? ' The payment deadline has passed — staff action needed (staff queue, no auto-release).' : ''}` }),
    fr: (v) => ({ subject: `Confirmée mais impayée : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Réservation confirmée il y a ${v.days} jour(s) : ${v.car} pour ${v.driver}, ${v.amount} ${v.currency} toujours impayés (prise en charge le ${v.date}).${v.paymentDue ? ` Paiement dû avant le ${v.paymentDue}.` : ''}${v.pastDue ? ' La date limite de paiement est passée — action du personnel requise (file d’attente, pas de libération automatique).' : ''}` }),
    ar: (v) => ({ subject: `مؤكدة ولكن غير مدفوعة: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `حجز مؤكد منذ ${v.days} يوم: ${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency} لا تزال غير مسددة (الاستلام ${v.date}).${v.paymentDue ? ` الدفع مستحق قبل ${v.paymentDue}.` : ''}${v.pastDue ? ' انتهت مهلة الدفع — يلزم تدخل الموظفين (قائمة انتظار، دون تحرير تلقائي).' : ''}` }),
    es: (v) => ({ subject: `Confirmada pero sin pagar: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Reserva confirmada hace ${v.days} día(s): ${v.car} para ${v.driver}, ${v.amount} ${v.currency} aún pendientes (recogida ${v.date}).${v.paymentDue ? ` Pago pendiente antes del ${v.paymentDue}.` : ''}${v.pastDue ? ' La fecha límite de pago ha pasado — se requiere acción del personal (cola, sin liberación automática).' : ''}` }),
  },
  'auto.overdue': {
    // R8-32 — `reason` is the closeWithBalance.reason of a Completed
    // contract, appended only when present (live rows carry none).
    en: (v) => ({ subject: `Overdue: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Overdue rental: ${v.car} for ${v.driver}, ${v.amount} ${v.currency} outstanding since ${v.date}. This is reminder #${v.repeatCount}.${v.reason ? ` Close note: ${v.reason}.` : ''}` }),
    fr: (v) => ({ subject: `En retard : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Location en retard : ${v.car} pour ${v.driver}, ${v.amount} ${v.currency} impayés depuis le ${v.date}. Ceci est le rappel n°${v.repeatCount}.${v.reason ? ` Note de clôture : ${v.reason}.` : ''}` }),
    ar: (v) => ({ subject: `متأخر: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `إيجار متأخر: ${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency} غير مسددة منذ ${v.date}. هذا هو التذكير رقم ${v.repeatCount}.${v.reason ? ` ملاحظة الإغلاق: ${v.reason}.` : ''}` }),
    es: (v) => ({ subject: `Vencido: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Alquiler vencido: ${v.car} para ${v.driver}, ${v.amount} ${v.currency} pendientes desde el ${v.date}. Este es el recordatorio n.º ${v.repeatCount}.${v.reason ? ` Nota de cierre: ${v.reason}.` : ''}` }),
  },
  'auto.expiry': {
    en: (v) => ({ subject: `${v.doc} expires ${v.date} — ${v.car}`, body: `${v.doc} for ${v.car} expires on ${v.date}.` }),
    fr: (v) => ({ subject: `${v.doc} expire le ${v.date} — ${v.car}`, body: `${v.doc} pour ${v.car} expire le ${v.date}.` }),
    ar: (v) => ({ subject: `${v.doc} ينتهي في ${v.date} — ${v.car}`, body: `${v.doc} للمركبة ${v.car} ينتهي في ${v.date}.` }),
    es: (v) => ({ subject: `${v.doc} vence el ${v.date} — ${v.car}`, body: `${v.doc} de ${v.car} vence el ${v.date}.` }),
  },
  'weekly.recap': {
    en: (v) => ({
      subject: `Weekly recap: ${v.pickups} pickups, ${v.returns} returns, ${v.overdueCount} overdue`,
      body: `This week: ${v.pickups} pickups, ${v.returns} returns, ${v.overdueCount} overdue rentals (${v.overdueAmount} ${v.currency} outstanding), ${v.expiring} documents expiring soon.`,
    }),
    fr: (v) => ({
      subject: `Récapitulatif hebdomadaire : ${v.pickups} prises en charge, ${v.returns} retours, ${v.overdueCount} en retard`,
      body: `Cette semaine : ${v.pickups} prises en charge, ${v.returns} retours, ${v.overdueCount} locations en retard (${v.overdueAmount} ${v.currency} impayés), ${v.expiring} documents bientôt expirés.`,
    }),
    ar: (v) => ({
      subject: `الملخص الأسبوعي: ${v.pickups} عمليات استلام، ${v.returns} عمليات إرجاع، ${v.overdueCount} متأخرة`,
      body: `هذا الأسبوع: ${v.pickups} عمليات استلام، ${v.returns} عمليات إرجاع، ${v.overdueCount} إيجارات متأخرة (${v.overdueAmount} ${v.currency} غير مسددة)، ${v.expiring} وثائق تنتهي قريبًا.`,
    }),
    es: (v) => ({
      subject: `Resumen semanal: ${v.pickups} recogidas, ${v.returns} devoluciones, ${v.overdueCount} vencidos`,
      body: `Esta semana: ${v.pickups} recogidas, ${v.returns} devoluciones, ${v.overdueCount} alquileres vencidos (${v.overdueAmount} ${v.currency} pendientes), ${v.expiring} documentos a punto de vencer.`,
    }),
  },
  // Manual reminders keep the exact text shape the scheduler already
  // sent (title — label — linked name, due date): the template only
  // wraps it so the delivery log has a key for it.
  'reminder.manual': {
    en: (v) => ({ subject: String(v.message || ''), body: String(v.message || '') }),
    fr: (v) => ({ subject: String(v.message || ''), body: String(v.message || '') }),
    ar: (v) => ({ subject: String(v.message || ''), body: String(v.message || '') }),
    es: (v) => ({ subject: String(v.message || ''), body: String(v.message || '') }),
  },
  'contract.signed': {
    en: (v) => ({ subject: `Client signed online: contract ${v.reference}`, body: `${v.driver} signed contract ${v.reference} online.` }),
    fr: (v) => ({ subject: `Client a signé en ligne : contrat ${v.reference}`, body: `${v.driver} a signé le contrat ${v.reference} en ligne.` }),
    ar: (v) => ({ subject: `وقع العميل عبر الإنترنت: العقد ${v.reference}`, body: `وقع ${v.driver} العقد ${v.reference} عبر الإنترنت.` }),
    es: (v) => ({ subject: `Cliente firmó en línea: contrato ${v.reference}`, body: `${v.driver} firmó el contrato ${v.reference} en línea.` }),
  },
}

const normaliseLocale = (language?: string): TemplateLocale => {
  if (language === 'fr' || language === 'ar' || language === 'es') return language
  return 'en'
}

// GH-03 / GH-14 / GH-11 — Wave 3.2 templates. Kept in a separate
// map (keyed by plain string) so the backend compiles before the
// shared NotificationTemplateKey union gains them (optional types
// script); renderNotificationTemplate consults both maps.
const extraTemplates: Record<string, Record<TemplateLocale, TemplateFn>> = {
  'auto.holdExpiring': {
    en: (v) => ({ subject: `Hold expiring: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Pay-later hold expires ${v.date}: ${v.car} for ${v.driver}, ${v.amount} ${v.currency} still outstanding. Confirm the reservation or the hold lapses.` }),
    fr: (v) => ({ subject: `Réservation expirant : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `La réservation « payer plus tard » expire le ${v.date} : ${v.car} pour ${v.driver}, ${v.amount} ${v.currency} toujours impayés. Confirmez la réservation, sinon elle expire.` }),
    ar: (v) => ({ subject: `الحجز ينتهي: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `ينتهي حجز «ادفع لاحقًا» في ${v.date}: ${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency} لا تزال غير مسددة. أكّد الحجز وإلا سينتهي.` }),
    es: (v) => ({ subject: `Reserva a punto de caducar: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `La reserva «pagar más tarde» caduca el ${v.date}: ${v.car} para ${v.driver}, ${v.amount} ${v.currency} aún pendientes. Confirme la reserva o caducará.` }),
  },
  'auto.paymentDue': {
    // R13-LIFE-08 — `deadline` names the payment deadline when the
    // nag fires as a deadline escalation (not a pickup nag).
    en: (v) => ({ subject: `Payment due before pickup: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Pickup ${v.date}: ${v.car} for ${v.driver}, ${v.amount} ${v.currency} still outstanding. Payment is at the counter only — pay in cash or by bank transfer at pickup.${v.deadline ? ` Payment due by ${v.deadline}.` : ''}` }),
    fr: (v) => ({ subject: `Paiement dû avant la prise en charge : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Prise en charge le ${v.date} : ${v.car} pour ${v.driver}, ${v.amount} ${v.currency} toujours impayés. Le paiement se fait uniquement au comptoir — payez en espèces ou par virement à la prise en charge.${v.deadline ? ` Paiement dû avant le ${v.deadline}.` : ''}` }),
    ar: (v) => ({ subject: `دفعة مستحقة قبل الاستلام: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `الاستلام ${v.date}: ${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency} لا تزال غير مسددة. الدفع عند الكاونتر فقط — ادفع نقدًا أو بتحويل بنكي عند الاستلام.${v.deadline ? ` الدفع مستحق قبل ${v.deadline}.` : ''}` }),
    es: (v) => ({ subject: `Pago pendiente antes de la recogida: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Recogida el ${v.date}: ${v.car} para ${v.driver}, ${v.amount} ${v.currency} aún pendientes. El pago es solo en el mostrador — pague en efectivo o por transferencia en la recogida.${v.deadline ? ` Pago pendiente antes del ${v.deadline}.` : ''}` }),
  },
  'auto.chargeApproved': {
    en: (v) => ({ subject: `Charge approved: ${v.amount} ${v.currency} — booking ${v.reference}`, body: `A ${v.type} charge of ${v.amount} ${v.currency} was approved on booking ${v.reference} (${v.car}, ${v.driver}). Reason: ${v.reason}. The amount is now due on the booking.` }),
    fr: (v) => ({ subject: `Frais approuvés : ${v.amount} ${v.currency} — réservation ${v.reference}`, body: `Des frais (${v.type}) de ${v.amount} ${v.currency} ont été approuvés sur la réservation ${v.reference} (${v.car}, ${v.driver}). Motif : ${v.reason}. Ce montant est désormais dû sur la réservation.` }),
    ar: (v) => ({ subject: `تمت الموافقة على رسوم: ${v.amount} ${v.currency} — الحجز ${v.reference}`, body: `تمت الموافقة على رسوم (${v.type}) بقيمة ${v.amount} ${v.currency} على الحجز ${v.reference} (${v.car}، ${v.driver}). السبب: ${v.reason}. هذا المبلغ مستحق الآن على الحجز.` }),
    es: (v) => ({ subject: `Cargo aprobado: ${v.amount} ${v.currency} — reserva ${v.reference}`, body: `Se aprobó un cargo (${v.type}) de ${v.amount} ${v.currency} en la reserva ${v.reference} (${v.car}, ${v.driver}). Motivo: ${v.reason}. El importe ahora es exigible en la reserva.` }),
  },
  'auto.settlement': {
    en: (v) => ({ subject: `Final settlement: booking ${v.reference} — ${v.outstanding} ${v.currency} outstanding`, body: `Your rental ${v.reference} (${v.car}, ${v.driver}) is complete. Total ${v.total} ${v.currency}, rent paid ${v.paid} ${v.currency}, outstanding ${v.outstanding} ${v.currency}.` }),
    fr: (v) => ({ subject: `Solde final : réservation ${v.reference} — ${v.outstanding} ${v.currency} restants`, body: `Votre location ${v.reference} (${v.car}, ${v.driver}) est terminée. Total ${v.total} ${v.currency}, loyer payé ${v.paid} ${v.currency}, reste ${v.outstanding} ${v.currency}.` }),
    ar: (v) => ({ subject: `التسوية النهائية: الحجز ${v.reference} — ${v.outstanding} ${v.currency} مستحقة`, body: `اكتمل إيجارك ${v.reference} (${v.car}، ${v.driver}). المجموع ${v.total} ${v.currency}، الإيجار المدفوع ${v.paid} ${v.currency}، المستحق ${v.outstanding} ${v.currency}.` }),
    es: (v) => ({ subject: `Liquidación final: reserva ${v.reference} — ${v.outstanding} ${v.currency} pendientes`, body: `Su alquiler ${v.reference} (${v.car}, ${v.driver}) ha terminado. Total ${v.total} ${v.currency}, alquiler pagado ${v.paid} ${v.currency}, pendiente ${v.outstanding} ${v.currency}.` }),
  },
  'auto.missedPickup': {
    en: (v) => ({ subject: `Missed pickup: ${v.car} — ${v.driver}`, body: `Pickup was ${v.date}: ${v.car} for ${v.driver} was not collected (${v.amount} ${v.currency} outstanding). Call the client or mark no-show.` }),
    fr: (v) => ({ subject: `Prise en charge manquée : ${v.car} — ${v.driver}`, body: `La prise en charge était le ${v.date} : ${v.car} pour ${v.driver} n'a pas été récupéré (${v.amount} ${v.currency} impayés). Appelez le client ou marquez absent.` }),
    ar: (v) => ({ subject: `استلام فائت: ${v.car} — ${v.driver}`, body: `كان الاستلام في ${v.date}: لم يتم استلام ${v.car} للسائق ${v.driver} (${v.amount} ${v.currency} غير مسددة). اتصل بالعميل أو سجّله غائبًا.` }),
    es: (v) => ({ subject: `Recogida perdida: ${v.car} — ${v.driver}`, body: `La recogida era el ${v.date}: ${v.car} para ${v.driver} no fue recogido (${v.amount} ${v.currency} pendientes). Llame al cliente o marque no presentado.` }),
  },
  'auto.overdueEscalate': {
    en: (v) => ({ subject: `ESCALATION — ${v.days} days overdue: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Overdue ${v.days} days since ${v.date}: ${v.car} for ${v.driver}, ${v.amount} ${v.currency} outstanding. Owner action needed.` }),
    fr: (v) => ({ subject: `ESCALADE — ${v.days} jours de retard : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `En retard de ${v.days} jours depuis le ${v.date} : ${v.car} pour ${v.driver}, ${v.amount} ${v.currency} impayés. Action du responsable requise.` }),
    ar: (v) => ({ subject: `تصعيد — متأخر ${v.days} يومًا: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `متأخر ${v.days} يومًا منذ ${v.date}: ${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency} غير مسددة. يلزم تدخل المسؤول.` }),
    es: (v) => ({ subject: `ESCALADA — ${v.days} días vencido: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Vencido desde hace ${v.days} días (desde el ${v.date}): ${v.car} para ${v.driver}, ${v.amount} ${v.currency} pendientes. Se requiere acción del responsable.` }),
  },
  'auto.pendingRefund': {
    en: (v) => ({ subject: `Pending refund: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Refund of ${v.amount} ${v.currency} for ${v.car} (${v.driver}) is still pending since ${v.date} (${v.reason}). Send it or resolve it.` }),
    fr: (v) => ({ subject: `Remboursement en attente : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Le remboursement de ${v.amount} ${v.currency} pour ${v.car} (${v.driver}) est toujours en attente depuis le ${v.date} (${v.reason}). Envoyez-le ou résolvez-le.` }),
    ar: (v) => ({ subject: `استرداد معلق: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `لا يزال استرداد ${v.amount} ${v.currency} لـ ${v.car} (${v.driver}) معلقًا منذ ${v.date} (${v.reason}). أرسله أو قم بتسويته.` }),
    es: (v) => ({ subject: `Reembolso pendiente: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `El reembolso de ${v.amount} ${v.currency} de ${v.car} (${v.driver}) sigue pendiente desde el ${v.date} (${v.reason}). Envíelo o resuélvalo.` }),
  },
  // R6-28 — the held-for-review notice (auto.holdReview): the
  // notifiers build their own i18n message today, so nothing
  // renders this entry yet; it makes the delivery key a
  // first-class template (the delivery-retry endpoint replays
  // the stored subject/body and never re-renders, so the key
  // choice does not break retry).
  'auto.holdReview': {
    en: (v) => ({ subject: `Held for review: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `Booking ${v.reference} (${v.car} for ${v.driver}, ${v.amount} ${v.currency}) is held for manual review since ${v.date}. Check the paid-unconfirmed queue.` }),
    fr: (v) => ({ subject: `En attente de vérification : ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `La réservation ${v.reference} (${v.car} pour ${v.driver}, ${v.amount} ${v.currency}) est en attente de vérification manuelle depuis le ${v.date}. Consultez la file des réservations payées non confirmées.` }),
    ar: (v) => ({ subject: `قيد المراجعة: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `الحجز ${v.reference} (${v.car} للسائق ${v.driver}، ${v.amount} ${v.currency}) قيد المراجعة اليدوية منذ ${v.date}. راجع قائمة الحجوزات المدفوعة غير المؤكدة.` }),
    es: (v) => ({ subject: `En revisión: ${v.car} — ${v.driver} — ${v.amount} ${v.currency}`, body: `La reserva ${v.reference} (${v.car} para ${v.driver}, ${v.amount} ${v.currency}) está en revisión manual desde el ${v.date}. Revise la cola de reservas pagadas sin confirmar.` }),
  },
  'auto.staleWorkOrder': {
    en: (v) => ({ subject: `Stale work order: ${v.title} — ${v.car}`, body: `Work order "${v.title}" for ${v.car} was scheduled for ${v.date} (${v.days} days ago) and is still Scheduled. Start it, reschedule it, or cancel it.` }),
    fr: (v) => ({ subject: `Ordre de travail en retard : ${v.title} — ${v.car}`, body: `L'ordre de travail « ${v.title} » pour ${v.car} était planifié le ${v.date} (il y a ${v.days} jours) et est toujours planifié. Démarrez-le, replanifiez-le ou annulez-le.` }),
    ar: (v) => ({ subject: `أمر عمل متأخر: ${v.title} — ${v.car}`, body: `كان أمر العمل "${v.title}" للسيارة ${v.car} مجدولًا ليوم ${v.date} (منذ ${v.days} أيام) وما زال في حالة "مجدول". ابدأه أو أعد جدولته أو ألغه.` }),
    es: (v) => ({ subject: `Orden de trabajo atrasada: ${v.title} — ${v.car}`, body: `La orden de trabajo «${v.title}» para ${v.car} estaba programada para el ${v.date} (hace ${v.days} días) y sigue programada. Iníciela, reprográmela o cancélela.` }),
  },
  // R10-C05 — the customer leg of the pickup / return reminders:
  // same `when` vars as the staff leg, plus the location name.
  'auto.pickupCustomer': {
    en: (v) => ({ subject: `Pickup ${v.when}: ${v.car} — ${v.location}`, body: `Your car is ready ${v.when} (${v.date}): ${v.car}, pickup at ${v.location}.` }),
    fr: (v) => ({ subject: `Prise en charge ${v.whenFr} : ${v.car} — ${v.location}`, body: `Votre voiture est prête ${v.whenFr} (${v.date}) : ${v.car}, prise en charge à ${v.location}.` }),
    ar: (v) => ({ subject: `الاستلام ${v.whenAr}: ${v.car} — ${v.location}`, body: `سيارتك جاهزة ${v.whenAr} (${v.date}): ${v.car}، الاستلام في ${v.location}.` }),
    es: (v) => ({ subject: `Recogida ${v.whenEs}: ${v.car} — ${v.location}`, body: `Su coche está listo ${v.whenEs} (${v.date}): ${v.car}, recogida en ${v.location}.` }),
  },
  'auto.returnCustomer': {
    en: (v) => ({ subject: `Return ${v.when}: ${v.car} — ${v.location}`, body: `Your rental ends ${v.when} (${v.date}): please return ${v.car} at ${v.location}.` }),
    fr: (v) => ({ subject: `Retour ${v.whenFr} : ${v.car} — ${v.location}`, body: `Votre location se termine ${v.whenFr} (${v.date}) : merci de rendre ${v.car} à ${v.location}.` }),
    ar: (v) => ({ subject: `الإرجاع ${v.whenAr}: ${v.car} — ${v.location}`, body: `ينتهي إيجارك ${v.whenAr} (${v.date}): يرجى إرجاع ${v.car} في ${v.location}.` }),
    es: (v) => ({ subject: `Devolución ${v.whenEs}: ${v.car} — ${v.location}`, body: `Su alquiler termina ${v.whenEs} (${v.date}): devuelva ${v.car} en ${v.location}.` }),
  },
  // R10-C04 — payment receipt, refund notice, issued-invoice mail.
  'payment.receipt': {
    en: (v) => ({ subject: `Payment received: ${v.amount} ${v.currency} — booking ${v.reference}`, body: `We received your payment of ${v.amount} ${v.currency} (${v.method}) for booking ${v.reference} (${v.car}). Thank you.` }),
    fr: (v) => ({ subject: `Paiement reçu : ${v.amount} ${v.currency} — réservation ${v.reference}`, body: `Nous avons reçu votre paiement de ${v.amount} ${v.currency} (${v.method}) pour la réservation ${v.reference} (${v.car}). Merci.` }),
    ar: (v) => ({ subject: `تم استلام الدفعة: ${v.amount} ${v.currency} — الحجز ${v.reference}`, body: `استلمنا دفعتك بقيمة ${v.amount} ${v.currency} (${v.method}) للحجز ${v.reference} (${v.car}). شكرًا.` }),
    es: (v) => ({ subject: `Pago recibido: ${v.amount} ${v.currency} — reserva ${v.reference}`, body: `Hemos recibido su pago de ${v.amount} ${v.currency} (${v.method}) para la reserva ${v.reference} (${v.car}). Gracias.` }),
  },
  'payment.refundNotice': {
    en: (v) => ({ subject: `Refund: ${v.amount} ${v.currency} — booking ${v.reference}`, body: `A refund of ${v.amount} ${v.currency} (${v.method}) was issued for booking ${v.reference} (${v.car}).${v.note ? ` ${v.note}` : ''}` }),
    fr: (v) => ({ subject: `Remboursement : ${v.amount} ${v.currency} — réservation ${v.reference}`, body: `Un remboursement de ${v.amount} ${v.currency} (${v.method}) a été émis pour la réservation ${v.reference} (${v.car}).${v.note ? ` ${v.note}` : ''}` }),
    ar: (v) => ({ subject: `استرداد: ${v.amount} ${v.currency} — الحجز ${v.reference}`, body: `تم إصدار استرداد بقيمة ${v.amount} ${v.currency} (${v.method}) للحجز ${v.reference} (${v.car}).${v.note ? ` ${v.note}` : ''}` }),
    es: (v) => ({ subject: `Reembolso: ${v.amount} ${v.currency} — reserva ${v.reference}`, body: `Se emitió un reembolso de ${v.amount} ${v.currency} (${v.method}) para la reserva ${v.reference} (${v.car}).${v.note ? ` ${v.note}` : ''}` }),
  },
  'invoice.issued': {
    en: (v) => ({ subject: `Invoice ${v.number} — booking ${v.reference}`, body: `Your invoice ${v.number} for booking ${v.reference} (${v.car}) is issued: total ${v.total} ${v.currency}. The PDF is attached.` }),
    fr: (v) => ({ subject: `Facture ${v.number} — réservation ${v.reference}`, body: `Votre facture ${v.number} pour la réservation ${v.reference} (${v.car}) est émise : total ${v.total} ${v.currency}. Le PDF est joint.` }),
    ar: (v) => ({ subject: `فاتورة ${v.number} — الحجز ${v.reference}`, body: `تم إصدار فاتورتك ${v.number} للحجز ${v.reference} (${v.car}): المجموع ${v.total} ${v.currency}. ملف PDF مرفق.` }),
    es: (v) => ({ subject: `Factura ${v.number} — reserva ${v.reference}`, body: `Su factura ${v.number} para la reserva ${v.reference} (${v.car}) está emitida: total ${v.total} ${v.currency}. El PDF va adjunto.` }),
  },
}

// R27 (gap-hunt #4) - numeric vars render grouped per locale
// (Intl.NumberFormat, same tags as approval money) instead of raw
// JS numbers (12000.5). Only money/count keys are formatted: a
// reference/invoice number/phone must never gain grouping. String
// values that parse as a plain number format too; pre-formatted or
// non-numeric strings pass through unchanged.
const MONEY_VAR_KEYS: ReadonlySet<string> = new Set([
  'amount', 'total', 'outstanding', 'paid', 'overdueAmount',
])
const COUNT_VAR_KEYS: ReadonlySet<string> = new Set([
  'days', 'repeatCount', 'pickups', 'returns', 'overdueCount', 'expiring',
])

const formatTemplateVars = (locale: TemplateLocale, vars: TemplateVars): TemplateVars => {
  const out: TemplateVars = { ...vars }
  const currency = typeof vars.currency === 'string' && vars.currency.trim()
    ? vars.currency.trim()
    : undefined
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined || value === '') {
      continue
    }
    const numeric = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(numeric)) {
      continue
    }
    if (MONEY_VAR_KEYS.has(key)) {
      out[key] = formatGroupedAmount(locale, numeric, currency)
    } else if (COUNT_VAR_KEYS.has(key)) {
      out[key] = formatGroupedAmount(locale, numeric)
    }
  }
  return out
}

// Arabic only: LTR inserts (amount+currency as one unit, reference,
// phone, date/time, deadline) get an LTR isolate (U+2066..U+2069)
// and operator/record text of unknown direction (car, driver,
// reason, note...) a first-strong isolate (U+2068..U+2069), the
// same treatment R26 gave approval notifications, so punctuation
// and amount order cannot scramble inside Arabic sentences. Other
// locales stay byte-clean apart from grouping. Wording unchanged;
// native-Arabic check still owed.
const LRI = '\u2066'
const FSI = '\u2068'
const PDI = '\u2069'
const LTR_VAR_KEYS = ['reference', 'number', 'phone', 'date', 'time', 'paymentDue', 'deadline']
const FSI_VAR_KEYS = [
  'car', 'driver', 'location', 'delivery', 'collection', 'reason',
  'note', 'title', 'doc', 'method', 'type', 'message',
]

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const isolateArabicInserts = (text: string, vars: TemplateVars): string => {
  let out = text.replace(
    /(-?[0-9][0-9.,]*[0-9]|-?[0-9]) ([A-Z]{3})(?![A-Z])/g,
    `${LRI}$1 $2${PDI}`,
  )
  const wrap = (keys: string[], open: string) => {
    // Longest values first so a short value nested in a longer one
    // is not wrapped inside the longer isolate.
    const values = keys
      .map((key) => String(vars[key] ?? '').trim())
      .filter((value) => value.length >= 2)
      .sort((a, b) => b.length - a.length)
    for (const value of [...new Set(values)]) {
      out = out.replace(
        new RegExp(`(?<!${escapeRegExp(open)})${escapeRegExp(value)}(?!${escapeRegExp(PDI)})`, 'g'),
        () => `${open}${value}${PDI}`,
      )
    }
  }
  wrap(LTR_VAR_KEYS, LRI)
  wrap(FSI_VAR_KEYS, FSI)
  return out
}

export const renderNotificationTemplate = (
  key: bookcarsTypes.NotificationTemplateKey,
  language: string | undefined,
  vars: TemplateVars,
): RenderedTemplate => {
  const locale = normaliseLocale(language)
  const fn = templates[key]?.[locale] || extraTemplates[key]?.[locale] || templates[key]?.en || extraTemplates[key]?.en
  const rendered = fn(formatTemplateVars(locale, vars))
  if (locale !== 'ar') {
    return rendered
  }
  return {
    subject: isolateArabicInserts(rendered.subject, vars),
    body: isolateArabicInserts(rendered.body, vars),
  }
}
