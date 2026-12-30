import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

export const strings = new LocalizedStrings({
  en: {
    TITLE: 'Returns to handle', TOMORROW: 'Returns tomorrow', RETURN_DAY: 'Returns today', LATE: 'LATE — car still out',
    BALANCE: 'To collect {amount} (balance + deposit due)', CALL: 'Call', WHATSAPP: 'WhatsApp', EXTEND: 'Extend', RETURN: 'Return / open booking',
    ACK: 'Acknowledge', SNOOZE: 'Snooze 1h', WA_NO_PHONE: 'No usable WhatsApp number for this client - call instead.', OUTCOME_PROMPT: 'Outcome (e.g. client confirmed 18:00, extending, no answer)',
    BUFFER_NOTE: 'No turnaround buffer is applied between rentals (0 min) — the next pickup time is the hard limit.',
  },
  fr: {
    TITLE: 'Retours à traiter', TOMORROW: 'Retour demain', RETURN_DAY: 'Retour aujourd’hui', LATE: 'EN RETARD — voiture toujours dehors',
    BALANCE: 'À encaisser {amount} (solde + caution due)', CALL: 'Appeler', WHATSAPP: 'WhatsApp', EXTEND: 'Prolonger', RETURN: 'Retour / ouvrir',
    ACK: 'Pris en charge', SNOOZE: 'Reporter 1 h', WA_NO_PHONE: 'Aucun numéro WhatsApp utilisable pour ce client - appelez plutôt.', OUTCOME_PROMPT: 'Résultat (ex. client confirmé 18h00, prolongation, pas de réponse)',
    BUFFER_NOTE: 'Aucun délai de préparation entre locations (0 min) — l’heure de la prochaine prise en charge est la limite.',
  },
  es: {
    TITLE: 'Devoluciones por gestionar', TOMORROW: 'Devuelve mañana', RETURN_DAY: 'Devuelve hoy', LATE: 'TARDE — coche aún fuera',
    BALANCE: 'A cobrar {amount} (saldo + fianza debida)', CALL: 'Llamar', WHATSAPP: 'WhatsApp', EXTEND: 'Ampliar', RETURN: 'Devolución / abrir',
    ACK: 'Confirmar gestión', SNOOZE: 'Posponer 1 h', WA_NO_PHONE: 'Sin número de WhatsApp utilizable para este cliente: llame en su lugar.', OUTCOME_PROMPT: 'Resultado (ej. cliente confirmó 18:00, amplía, sin respuesta)',
    BUFFER_NOTE: 'Sin tiempo de preparación entre alquileres (0 min).',
  },
  ar: {
    TITLE: 'إرجاعات للمعالجة', TOMORROW: 'إرجاع غدًا', RETURN_DAY: 'إرجاع اليوم', LATE: 'متأخر — السيارة لم تُرجع',
    BALANCE: 'المستحق {amount} (الرصيد + مبلغ الضمان المستحق)', CALL: 'اتصال', WHATSAPP: 'واتساب', EXTEND: 'تمديد', RETURN: 'إرجاع / فتح الحجز',
    ACK: 'تم الاستلام', SNOOZE: 'تأجيل ساعة', WA_NO_PHONE: 'لا يوجد رقم واتساب صالح لهذا العميل - اتصل بدلاً من ذلك.', OUTCOME_PROMPT: 'النتيجة (مثال: أكد العميل 18:00، تمديد، لا رد)',
    BUFFER_NOTE: 'لا يوجد وقت تحضير بين الإيجارات (0 دقيقة).',
  },
})

langHelper.setLanguage(strings)
