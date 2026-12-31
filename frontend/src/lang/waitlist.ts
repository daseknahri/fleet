import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Prévenez-moi quand un véhicule se libère',
    TITLE_CAR: 'Prévenez-moi quand ce véhicule se libère',
    DESC: 'Laissez votre e-mail ou votre numéro WhatsApp : nous vous préviendrons une seule fois si un véhicule devient disponible pour vos dates.',
    EMAIL: 'E-mail',
    WHATSAPP: 'Numéro WhatsApp',
    CONSENT: 'J’accepte d’être contacté(e) une fois au sujet de la disponibilité pour ces dates.',
    SUBMIT: 'Me prévenir',
    SUCCESS: 'C’est noté ! Nous vous préviendrons une fois si un véhicule se libère.',
    CONSENT_REQUIRED: 'Cochez la case pour que nous puissions vous contacter.',
    CONTACT_REQUIRED: 'Indiquez un e-mail ou un numéro WhatsApp valide.',
    REMINDER_CONSENT: 'Optionnel : envoyez-moi un seul rappel par e-mail si je ne termine pas cette réservation.',
    REMINDER_SAVED: 'Rappel enregistré : un seul e-mail si vous ne terminez pas.',
  },
  ar: {
    TITLE: 'أخبروني عندما تتوفر سيارة',
    TITLE_CAR: 'أخبروني عندما تتوفر هذه السيارة',
    DESC: 'اتركوا بريدكم الإلكتروني أو رقم واتساب: سنخبركم مرة واحدة إذا توفرت سيارة لتواريخكم.',
    EMAIL: 'البريد الإلكتروني',
    WHATSAPP: 'رقم واتساب',
    CONSENT: 'أوافق على أن يتم الاتصال بي مرة واحدة بخصوص التوفر لهذه التواريخ.',
    SUBMIT: 'أخبروني',
    SUCCESS: 'تم التسجيل! سنخبركم مرة واحدة إذا توفرت سيارة.',
    CONSENT_REQUIRED: 'ضعوا علامة في المربع حتى نتمكن من الاتصال بكم.',
    CONTACT_REQUIRED: 'أدخلوا بريدًا إلكترونيًا أو رقم واتساب صحيحًا.',
    REMINDER_CONSENT: 'اختياري: أرسلوا لي تذكيرًا واحدًا بالبريد إذا لم أتمم هذا الحجز.',
    REMINDER_SAVED: 'تم تسجيل التذكير: رسالة واحدة إذا لم تتمموا الحجز.',
  },
  en: {
    TITLE: 'Notify me when a car frees up',
    TITLE_CAR: 'Notify me when this car frees up',
    DESC: 'Leave your email or WhatsApp number: we will notify you once if a car becomes available for your dates.',
    EMAIL: 'Email',
    WHATSAPP: 'WhatsApp number',
    CONSENT: 'I agree to be contacted once about availability for these dates.',
    SUBMIT: 'Notify me',
    SUCCESS: 'Noted! We will notify you once if a car frees up.',
    CONSENT_REQUIRED: 'Tick the box so we can contact you.',
    CONTACT_REQUIRED: 'Enter a valid email or WhatsApp number.',
    REMINDER_CONSENT: 'Optional: email me one reminder if I do not finish this booking.',
    REMINDER_SAVED: 'Reminder saved: one email only if you do not finish.',
  },
  es: {
    TITLE: 'Avísame cuando se libere un coche',
    TITLE_CAR: 'Avísame cuando se libere este coche',
    DESC: 'Deja tu correo o tu número de WhatsApp: te avisaremos una sola vez si un coche queda disponible para tus fechas.',
    EMAIL: 'Correo',
    WHATSAPP: 'Número de WhatsApp',
    CONSENT: 'Acepto que me contacten una vez sobre la disponibilidad para estas fechas.',
    SUBMIT: 'Avísame',
    SUCCESS: '¡Anotado! Te avisaremos una vez si se libera un coche.',
    CONSENT_REQUIRED: 'Marca la casilla para que podamos contactarte.',
    CONTACT_REQUIRED: 'Introduce un correo o un número de WhatsApp válido.',
    REMINDER_CONSENT: 'Opcional: envíame un solo recordatorio por correo si no termino esta reserva.',
    REMINDER_SAVED: 'Recordatorio guardado: un solo correo si no terminas.',
  },
})

langHelper.setLanguage(strings)
export { strings }
