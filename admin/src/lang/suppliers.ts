import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    PAGE_TITLE: 'Fournisseurs',
    NEW_SUPPLIER: 'Nouveau fournisseur',
    SUPPLIER: 'fournisseur',
    SUPPLIERS: 'fournisseurs',
  },
  ar: {
    PAGE_TITLE: 'الموردون',
    NEW_SUPPLIER: 'مورد جديد',
    SUPPLIER: 'المورد',
    SUPPLIERS: 'الموردون',
  },
  en: {
    PAGE_TITLE: 'Suppliers',
    NEW_SUPPLIER: 'New supplier',
    SUPPLIER: 'supplier',
    SUPPLIERS: 'Suppliers',
  },
  es: {
    PAGE_TITLE: 'Proveedores',
    NEW_SUPPLIER: 'Nuevo proveedor',
    SUPPLIER: 'proveedor',
    SUPPLIERS: 'proveedores',
  },
})

langHelper.setLanguage(strings)
export { strings }
