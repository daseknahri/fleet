import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    PICK_UP_LOCATION: 'Lieu de prise en charge', CHANNEL: 'Source', CHANNEL_ALL: 'Toutes', CHANNEL_PHONE: 'Téléphone', CHANNEL_WALKIN: 'Sur place', CHANNEL_WEBSITE: 'Site web',
    DROP_OFF_LOCATION: 'Lieu de restitution',
  },
  ar: {
    PICK_UP_LOCATION: 'مكان الاستلام', CHANNEL: 'المصدر', CHANNEL_ALL: 'الكل', CHANNEL_PHONE: 'هاتف', CHANNEL_WALKIN: 'في الوكالة', CHANNEL_WEBSITE: 'الموقع',
    DROP_OFF_LOCATION: 'مكان التسليم',
  },
  en: {
    PICK_UP_LOCATION: 'Pick-up location', CHANNEL: 'Source', CHANNEL_ALL: 'All', CHANNEL_PHONE: 'Phone', CHANNEL_WALKIN: 'Walk-in', CHANNEL_WEBSITE: 'Website',
    DROP_OFF_LOCATION: 'Drop-off location',
  },
  es: {
    PICK_UP_LOCATION: 'Lugar de recogida', CHANNEL: 'Origen', CHANNEL_ALL: 'Todas', CHANNEL_PHONE: 'Teléfono', CHANNEL_WALKIN: 'En la agencia', CHANNEL_WEBSITE: 'Sitio web',
    DROP_OFF_LOCATION: 'Lugar de entrega',
  },
})

langHelper.setLanguage(strings)
export { strings }
