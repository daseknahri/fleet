import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    DELETE_USER: 'Êtes-vous sûr de vouloir supprimer cet utilisateur et toutes ses données ?',
    DELETE_USERS: 'Êtes-vous sûr de vouloir supprimer les utilisateurs sélectionnés et toutes leurs données ?',
    DELETE_SELECTION: 'Supprimer les utilisateurs sélectionnés',
    BLACKLIST: 'Ajouter à la liste noire',
    EMPTY_LIST: 'Aucun client à afficher. Si une recherche ou un filtre est actif, effacez-le ; sinon les clients apparaissent ici après leur première réservation, ou ajoutez-en un avec « Ajouter un client ».',
    BALANCE_DUE: 'Solde dû',
    CLIENT_STATUS: 'Statut',
    DOCUMENTS: 'Documents',
    PHONE_INVALID_WARNING: 'Numéro invalide ou trop court — à corriger',
    DOCUMENTS_MISSING: 'Documents manquants',
    DOCUMENTS_EXPIRED: 'Documents expirés',
  },
  en: {
    DELETE_USER: 'Are you sure you want to delete this user and all his data?',
    DELETE_USERS: 'Are you sure you want to delete the selected users and all their data?',
    DELETE_SELECTION: 'Delete selectied users',
    BLACKLIST: 'Add to the blacklist',
    EMPTY_LIST: 'No customers to show. If a search or filter is active, clear it; otherwise customers appear here after their first booking, or add one with “Add customer”.',
    BALANCE_DUE: 'Balance due',
    CLIENT_STATUS: 'Status',
    DOCUMENTS: 'Documents',
    PHONE_INVALID_WARNING: 'Invalid or too-short number — fix it',
    DOCUMENTS_MISSING: 'Missing documents',
    DOCUMENTS_EXPIRED: 'Expired documents',
  },
  ar: {
    DELETE_USER: 'هل تريد حذف هذا المستخدم وجميع بياناته؟',
    DELETE_USERS: 'هل تريد حذف المستخدمين المحددين وجميع بياناتهم؟',
    DELETE_SELECTION: 'حذف المستخدمين المحددين',
    BLACKLIST: 'إضافة إلى القائمة السوداء',
    EMPTY_LIST: 'لا عملاء لعرضهم. إن كان بحث أو عامل تصفية مفعّلاً فامسحه؛ وإلا يظهر العملاء هنا بعد أول حجز، أو أضف عميلاً جديداً.',
    BALANCE_DUE: 'المبلغ المستحق',
    CLIENT_STATUS: 'الحالة',
    DOCUMENTS: 'المستندات',
    PHONE_INVALID_WARNING: 'رقم غير صالح أو قصير جداً — صحّحه',
    DOCUMENTS_MISSING: 'مستندات ناقصة',
    DOCUMENTS_EXPIRED: 'مستندات منتهية',
  },
  es: {
    DELETE_USER: '¿Estás seguro de que quieres eliminar a este usuario y todos sus datos?',
    DELETE_USERS: '¿Estás seguro de que quieres eliminar a los usuarios seleccionados y todos sus datos?',
    DELETE_SELECTION: 'Eliminar los usuarios seleccionados',
    BLACKLIST: 'Añadir a la lista negra',
    EMPTY_LIST: 'No hay clientes para mostrar. Si hay una búsqueda o un filtro activo, bórrelo; si no, aparecen aquí tras su primera reserva, o añada uno con «Añadir cliente».',
    BALANCE_DUE: 'Saldo adeudado',
    CLIENT_STATUS: 'Estado',
    DOCUMENTS: 'Documentos',
    PHONE_INVALID_WARNING: 'Número no válido o demasiado corto — corríjalo',
    DOCUMENTS_MISSING: 'Documentos faltantes',
    DOCUMENTS_EXPIRED: 'Documentos vencidos',
  },
})

langHelper.setLanguage(strings)
export { strings }
