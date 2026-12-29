import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    EMPTY_LIST: 'Aucun fournisseur à afficher. Si une recherche est active, effacez-la ; sinon ajoutez le premier fournisseur.',
    VIEW_SUPPLIER: 'Voir le profil de ce fournisseur',
    DELETE_SUPPLIER: 'Êtes-vous sûr de vouloir supprimer ce fournisseur et toutes ses données ?',
  },
  en: {
    EMPTY_LIST: 'No suppliers to show. If a search is active, clear it; otherwise add the first supplier.',
    VIEW_SUPPLIER: 'View supplier profile',
    DELETE_SUPPLIER: 'Are you sure you want to delete this supplier and all its data?',
  },
  ar: {
    EMPTY_LIST: 'لا موردين لعرضهم. إن كان بحث مفعّلاً فامسحه؛ وإلا أضف أول مورد.',
    VIEW_SUPPLIER: 'عرض ملف المورد',
    DELETE_SUPPLIER: 'هل تريد حذف هذا المورد وجميع بياناته؟',
  },
  es: {
    EMPTY_LIST: 'No hay proveedores para mostrar. Si hay una búsqueda activa, bórrela; si no, añada el primer proveedor.',
    VIEW_SUPPLIER: 'Ver perfil del proveedor',
    DELETE_SUPPLIER: '¿Estás seguro de que quieres eliminar este proveedor y todos sus datos?',
  },
})

langHelper.setLanguage(strings)
export { strings }
