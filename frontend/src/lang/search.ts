import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SHOW_FILTERS: 'Afficher les filtres',
    SEARCH_HEADING: 'Résultats de recherche',
    HILE_FILTERS: 'Masquer les filtres',
    FETCH_SUPPLIERS_ERROR: 'Échec de la récupération des fournisseurs',
    SORT_LABEL: 'Trier par',
    SORT_DEFAULT: 'Par défaut',
    SORT_PRICE_ASC: 'Prix croissant',
    SORT_PRICE_DESC: 'Prix décroissant',
    SORT_RATING: 'Meilleures notes',
  },
  ar: { SHOW_FILTERS: 'إظهار الفلاتر', HILE_FILTERS: 'إخفاء الفلاتر', SEARCH_HEADING: 'نتائج البحث', FETCH_SUPPLIERS_ERROR: 'تعذّر جلب المورّدين', SORT_LABEL: 'ترتيب حسب', SORT_DEFAULT: 'الافتراضي', SORT_PRICE_ASC: 'السعر: من الأقل إلى الأعلى', SORT_PRICE_DESC: 'السعر: من الأعلى إلى الأقل', SORT_RATING: 'الأعلى تقييمًا' },
  en: {
    SHOW_FILTERS: 'Show Filters',
    SEARCH_HEADING: 'Search results',
    HILE_FILTERS: 'Hide Filters',
    FETCH_SUPPLIERS_ERROR: 'Failed to fetch suppliers',
    SORT_LABEL: 'Sort by',
    SORT_DEFAULT: 'Default',
    SORT_PRICE_ASC: 'Price: low to high',
    SORT_PRICE_DESC: 'Price: high to low',
    SORT_RATING: 'Highest rated',
  },
  es: {
    SHOW_FILTERS: 'Mostrar filtros',
    SEARCH_HEADING: 'Resultados de búsqueda',
    HILE_FILTERS: 'Ocultar filtros',
    FETCH_SUPPLIERS_ERROR: 'Error al cargar los proveedores',
    SORT_LABEL: 'Ordenar por',
    SORT_DEFAULT: 'Predeterminado',
    SORT_PRICE_ASC: 'Precio: de menor a mayor',
    SORT_PRICE_DESC: 'Precio: de mayor a menor',
    SORT_RATING: 'Mejor valorados',
  },
})

langHelper.setLanguage(strings)
export { strings }
