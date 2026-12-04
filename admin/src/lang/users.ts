import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    USERS: 'Utilisateurs',
    NEW_USER: 'Nouvel utilisateur',
  },
  ar: {
    USERS: 'المستخدمون',
    NEW_USER: 'مستخدم جديد',
  },
  en: {
    USERS: 'Users',
    NEW_USER: 'New user',
  },
  es: {
    USERS: 'Usuarios',
    NEW_USER: 'Nuevo usuario',
  },
})

langHelper.setLanguage(strings)
export { strings }
