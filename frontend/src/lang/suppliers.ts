import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Nos agences',
    INTRO: 'Louez auprès d’une agence vérifiée — chaque agence ci-dessous gère sa propre flotte et ses tarifs.',
  },
  en: {
    TITLE: 'Our agencies',
    INTRO: 'Rent from a verified agency — each agency below runs its own fleet and rates.',
  },
  ar: {
    TITLE: 'وكالاتنا',
    INTRO: 'استأجر من وكالة موثوقة — كل وكالة أدناه تدير أسطولها وأسعارها الخاصة.',
  },
  es: {
    TITLE: 'Nuestras agencias',
    INTRO: 'Alquile en una agencia verificada: cada agencia gestiona su propia flota y tarifas.',
  },
})

langHelper.setLanguage(strings)
export { strings }
