import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SELECT_LOCATION: 'Choisir ce lieu',
    NEW: 'Nouveau',
    AVALIABLE_LOCATION: 'lieu disponible',
    AVALIABLE_LOCATIONS: 'lieux disponibles',
  },
  en: {
    SELECT_LOCATION: 'Select Location',
    NEW: 'New',
    AVALIABLE_LOCATION: 'available location',
    AVALIABLE_LOCATIONS: 'available locations',
  },
  ar: {
    SELECT_LOCATION: 'اختر هذا الموقع',
    NEW: 'جديد',
    AVALIABLE_LOCATION: 'موقع متاح',
    AVALIABLE_LOCATIONS: 'مواقع متاحة',
  },
  es: {
    SELECT_LOCATION: 'Seleccionar ubicación',
    NEW: 'Nuevo',
    AVALIABLE_LOCATION: 'ubicación disponible',
    AVALIABLE_LOCATIONS: 'ubicaciones disponibles',
  },
})

langHelper.setLanguage(strings)
export { strings }
