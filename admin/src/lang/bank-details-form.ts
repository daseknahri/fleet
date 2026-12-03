import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    BANK_DETAILS: 'Détails bancaires',
    ACCOUNT_HOLDER: 'Titulaire du compte',
    BANK_NAME: 'Nom de la banque',
    IBAN: 'IBAN',
    SWIFT_BIC: 'SWIFT/BIC',
    SHOW_BANK_DETAILS_PAGE: 'Afficher la page des détails bancaires',
    LOAD_ERROR: 'Impossible de charger les détails bancaires.',
    PAGE_DISABLED: 'La page des détails bancaires est désactivée — activez-la dans Réglages → Détails bancaires.',
    OPEN_SETTINGS: 'Ouvrir les réglages',
    RETRY: 'Réessayer',
  },
  en: {
    BANK_DETAILS: 'Bank Details',
    ACCOUNT_HOLDER: 'Account Holder',
    BANK_NAME: 'Bank Name',
    IBAN: 'IBAN',
    SWIFT_BIC: 'SWIFT/BIC',
    SHOW_BANK_DETAILS_PAGE: 'Show Bank Details Page',
    LOAD_ERROR: 'Could not load bank details.',
    PAGE_DISABLED: 'The bank details page is turned off — enable it in Settings → Bank Details.',
    OPEN_SETTINGS: 'Open settings',
    RETRY: 'Retry',
  },
  ar: {
    BANK_DETAILS: 'التفاصيل البنكية',
    ACCOUNT_HOLDER: 'صاحب الحساب',
    BANK_NAME: 'اسم البنك',
    IBAN: 'IBAN',
    SWIFT_BIC: 'SWIFT/BIC',
    SHOW_BANK_DETAILS_PAGE: 'إظهار صفحة التفاصيل البنكية',
    LOAD_ERROR: 'تعذّر تحميل التفاصيل البنكية.',
    PAGE_DISABLED: 'صفحة التفاصيل البنكية معطّلة — فعّلها من الإعدادات ← التفاصيل البنكية.',
    OPEN_SETTINGS: 'فتح الإعدادات',
    RETRY: 'إعادة المحاولة',
  },
  es: {
    BANK_DETAILS: 'Detalles bancarios',
    ACCOUNT_HOLDER: 'Titular de la cuenta',
    BANK_NAME: 'Nombre del banco',
    IBAN: 'IBAN',
    SWIFT_BIC: 'SWIFT/BIC',
    SHOW_BANK_DETAILS_PAGE: 'Mostrar la página de detalles bancarios',
    LOAD_ERROR: 'No se pudieron cargar los detalles bancarios.',
    PAGE_DISABLED: 'La página de detalles bancarios está desactivada: actívela en Ajustes → Detalles bancarios.',
    OPEN_SETTINGS: 'Abrir ajustes',
    RETRY: 'Reintentar',
  },
})

langHelper.setLanguage(strings)
export { strings }
