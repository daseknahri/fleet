import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

// R36 gap-hunt #11 (2027-01-01) — public reviews on the car page.
// Honest empty state in every language: no fake reviews, ever.
const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Avis clients',
    NO_REVIEWS: "Pas encore d'avis pour cette voiture.",
    LOADING: 'Chargement des avis…',
    LOAD_ERROR: 'Les avis sont momentanément indisponibles.',
    RETRY: 'Réessayer',
    LOAD_MORE: "Voir plus d'avis",
    REVIEWS_COUNT: 'avis',
    VERIFIED_RENTAL: 'Location vérifiée',
  },
  en: {
    TITLE: 'Customer reviews',
    NO_REVIEWS: 'No reviews yet for this car.',
    LOADING: 'Loading reviews…',
    LOAD_ERROR: 'Reviews are temporarily unavailable.',
    RETRY: 'Try again',
    LOAD_MORE: 'See more reviews',
    REVIEWS_COUNT: 'reviews',
    VERIFIED_RENTAL: 'Verified rental',
  },
  ar: {
    TITLE: 'آراء العملاء',
    NO_REVIEWS: 'لا توجد آراء بعد لهذه السيارة.',
    LOADING: 'جار تحميل الآراء…',
    LOAD_ERROR: 'الآراء غير متاحة مؤقتًا.',
    RETRY: 'حاول مرة أخرى',
    LOAD_MORE: 'عرض المزيد من الآراء',
    REVIEWS_COUNT: 'رأيًا',
    VERIFIED_RENTAL: 'كراء موثّق',
  },
  es: {
    TITLE: 'Opiniones de clientes',
    NO_REVIEWS: 'Todavía no hay opiniones para este coche.',
    LOADING: 'Cargando opiniones…',
    LOAD_ERROR: 'Las opiniones no están disponibles temporalmente.',
    RETRY: 'Intentar de nuevo',
    LOAD_MORE: 'Ver más opiniones',
    REVIEWS_COUNT: 'opiniones',
    VERIFIED_RENTAL: 'Alquiler verificado',
  },
})

langHelper.setLanguage(strings)
export { strings }
