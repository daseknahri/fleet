import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

// Fullproc-D 2026-12-25 - honest offline state for the storefront,
// mirroring the admin (GA-Q4-4): banner while offline, mutations
// blocked before sending, nothing queued silently.
const strings = new LocalizedStrings({
  fr: {
    OFFLINE_BANNER: 'Vous êtes hors ligne — les envois sont suspendus jusqu’au retour de la connexion.',
    OFFLINE_MUTATION_BLOCKED: 'Hors ligne : cet envoi n’a pas été enregistré. Reconnectez-vous puis réessayez.',
    OFFLINE_BACK_ONLINE: 'Connexion rétablie.',
  },
  ar: {
    OFFLINE_BANNER: 'أنت غير متصل — الإرسال متوقف حتى عودة الاتصال.',
    OFFLINE_MUTATION_BLOCKED: 'غير متصل: لم يتم حفظ هذا الإرسال. أعد الاتصال ثم حاول مرة أخرى.',
    OFFLINE_BACK_ONLINE: 'عاد الاتصال.',
  },
  en: {
    OFFLINE_BANNER: 'You are offline — sending is paused until you are back online.',
    OFFLINE_MUTATION_BLOCKED: 'Offline: this was not saved. Reconnect and try again.',
    OFFLINE_BACK_ONLINE: 'Back online.',
  },
  es: {
    OFFLINE_BANNER: 'Estás sin conexión: los envíos están en pausa hasta que vuelvas a conectarte.',
    OFFLINE_MUTATION_BLOCKED: 'Sin conexión: esto no se guardó. Vuelve a conectarte e inténtalo de nuevo.',
    OFFLINE_BACK_ONLINE: 'Conexión restablecida.',
  },
})

langHelper.setLanguage(strings)
export { strings }