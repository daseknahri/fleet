import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    COMPLETE_WORK: 'Terminer le travail',
    EMPTY_LIST: 'Rien pour le moment. Les nouvelles réservations, paiements déclarés et échéances apparaîtront ici. Une notification n’est pas une preuve de paiement : vérifiez toujours l’argent reçu.',
    VIEW: 'Consulter',
    MARK_AS_READ: 'Marquer comme lu',
    MARK_AS_UNREAD: 'Marquer comme non lu',
    MARK_ALL_AS_READ: 'Tout marquer comme lu',
    MARK_ALL_AS_UNREAD: 'Tout marquer comme non lu',
    DELETE_ALL: 'Tout supprimer',
    DELETE_NOTIFICATION: 'Êtes-vous sûr de vouloir supprimer cette notification ?',
    DELETE_NOTIFICATIONS: 'Êtes-vous sûr de vouloir supprimer ces notifications ?',
  },
  en: {
    COMPLETE_WORK: 'Complete the work',
    EMPTY_LIST: 'Nothing yet. New reservations, declared payments and due dates will appear here. A notification is not proof of payment: always verify money received.',
    VIEW: 'View',
    MARK_AS_READ: 'Mark as read',
    MARK_AS_UNREAD: 'Mark as unread',
    MARK_ALL_AS_READ: 'Mark all as read',
    MARK_ALL_AS_UNREAD: 'Mark all as unread',
    DELETE_ALL: 'Delete all',
    DELETE_NOTIFICATION: 'Are you sure you want to delete this notification?',
    DELETE_NOTIFICATIONS: 'Are you sure you want to delete these notifications?',
  },
  ar: {
    COMPLETE_WORK: 'إكمال العمل',
    EMPTY_LIST: 'لا شيء حاليًا. ستظهر هنا الحجوزات الجديدة والمدفوعات المعلنة والاستحقاقات. الإشعار ليس دليل دفع: تحقق دائمًا من المال المستلم.',
    VIEW: 'عرض',
    MARK_AS_READ: 'تحديد كمقروء',
    MARK_AS_UNREAD: 'تحديد كغير مقروء',
    MARK_ALL_AS_READ: 'تحديد الكل كمقروء',
    MARK_ALL_AS_UNREAD: 'تحديد الكل كغير مقروء',
    DELETE_ALL: 'حذف الكل',
    DELETE_NOTIFICATION: 'هل تريد حذف هذا الإشعار؟',
    DELETE_NOTIFICATIONS: 'هل تريد حذف هذه الإشعارات؟',
  },
  es: {
    COMPLETE_WORK: 'Completar el trabajo',
    EMPTY_LIST: 'Nada por ahora. Las nuevas reservas, pagos declarados y vencimientos aparecerán aquí. Una notificación no es prueba de pago: verifique siempre el dinero recibido.',
    VIEW: 'Ver',
    MARK_AS_READ: 'Marcar como leído',
    MARK_AS_UNREAD: 'Marcar como no leído',
    MARK_ALL_AS_READ: 'Marcar todo como leído',
    MARK_ALL_AS_UNREAD: 'Marcar todo como no leído',
    DELETE_ALL: 'Eliminar todo',
    DELETE_NOTIFICATION: '¿Estás seguro de que quieres eliminar esta notificación?',
    DELETE_NOTIFICATIONS: '¿Estás seguro de que quieres eliminar estas notificaciones?',
  },
})

langHelper.setLanguage(strings)
export { strings }
