import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SEARCH_PLACEHOLDER: 'Rechercher contrats, véhicules…',
    SEARCH_LABEL: 'Recherche globale',
    NO_RESULTS: 'Aucun résultat',
  },
  ar: {
    SEARCH_PLACEHOLDER: 'ابحث عن عقد أو سيارة أو عميل…',
    SEARCH_LABEL: 'بحث شامل',
    NO_RESULTS: 'لا توجد نتائج',
  },
  en: {
    SEARCH_PLACEHOLDER: 'Search bookings, cars…',
    SEARCH_LABEL: 'Global search',
    NO_RESULTS: 'No results',
  },
  es: {
    SEARCH_PLACEHOLDER: 'Buscar reservas, coches…',
    SEARCH_LABEL: 'Búsqueda global',
    NO_RESULTS: 'Sin resultados',
  },
})

langHelper.setLanguage(strings)
export { strings }
