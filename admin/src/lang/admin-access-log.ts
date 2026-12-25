import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Journal des accès admin', SUBTITLE: 'Chaque accès d’un administrateur plateforme aux données d’une agence : qui a agi, dans quelle agence, pour quoi, et quand. Les lectures sans agence sélectionnée couvraient toutes les agences et s’affichent comme « Toutes les agences (aucune sélectionnée) » — ce sont des lectures de données d’agence, pas une plateforme séparée.', LOADING: 'Chargement du journal…', ERROR: 'Le journal n’a pas pu être chargé.', EMPTY: 'Aucun accès enregistré pour le moment.', REFRESH: 'Actualiser', APPLY: 'Appliquer les filtres', CLEAR: 'Effacer', AGENCY: 'Agence', AGENCY_ALL: 'Toutes les agences', AGENCY_PLATFORM_WIDE: 'Toutes les agences (aucune sélectionnée)', ACTOR: 'Acteur', ACTOR_PLACEHOLDER: 'Identifiant de l’administrateur', ACTION: 'Action', ACTION_PLACEHOLDER: 'p. ex. car: ou agency:readExpenses', DATE: 'Date', METHOD: 'Méthode', PATH: 'Chemin', PLATFORM_WIDE: 'Toutes les agences (aucune sélectionnée)', PREV: 'Précédent', NEXT: 'Suivant', PAGE: 'Page', OF: 'sur',
    REPEATS: '×{count} répétitions', LABEL_WHATSAPP_QUEUE: 'File des paiements WhatsApp (lecture répétée)', LABEL_PENDING_REFUNDS: 'Remboursements en attente (lecture répétée)', LABEL_OVERDUE_PAYMENTS: 'Paiements en retard (lecture)', LABEL_APPROVALS: 'Approbations (lecture)', LABEL_DELIVERY_LOG: 'Journal des envois de notifications (lecture)',
    CONTINUES_FROM_PREV: 'suite de la page précédente', CONTINUES_ON_NEXT: 'se poursuit à la page suivante',
  },
  ar: {
    TITLE: 'سجل وصول المسؤول', SUBTITLE: 'كل وصول لمسؤول المنصة إلى بيانات وكالة: من تصرف، في أي وكالة، ماذا فعل، ومتى. القراءات دون تحديد وكالة شملت كل الوكالات وتظهر كـ «كل الوكالات (لم تُحدد واحدة)» — هي قراءات لبيانات الوكالات، وليست منصة منفصلة.', LOADING: 'جار تحميل السجل…', ERROR: 'تعذر تحميل السجل.', EMPTY: 'لا يوجد وصول مسجل بعد.', REFRESH: 'تحديث', APPLY: 'تطبيق عوامل التصفية', CLEAR: 'مسح', AGENCY: 'الوكالة', AGENCY_ALL: 'كل الوكالات', AGENCY_PLATFORM_WIDE: 'كل الوكالات (لم تُحدد واحدة)', ACTOR: 'الفاعل', ACTOR_PLACEHOLDER: 'معرف المسؤول', ACTION: 'الإجراء', ACTION_PLACEHOLDER: 'مثال: car: أو agency:readExpenses', DATE: 'التاريخ', METHOD: 'الطريقة', PATH: 'المسار', PLATFORM_WIDE: 'كل الوكالات (لم تُحدد واحدة)', PREV: 'السابق', NEXT: 'التالي', PAGE: 'الصفحة', OF: 'من',
    REPEATS: '×{count} تكرار', LABEL_WHATSAPP_QUEUE: 'قائمة مدفوعات واتساب (قراءة متكررة)', LABEL_PENDING_REFUNDS: 'المبالغ المستردة المعلقة (قراءة متكررة)', LABEL_OVERDUE_PAYMENTS: 'المدفوعات المتأخرة (قراءة)', LABEL_APPROVALS: 'الموافقات (قراءة)', LABEL_DELIVERY_LOG: 'سجل تسليم الإشعارات (قراءة)',
    CONTINUES_FROM_PREV: 'تكملة من الصفحة السابقة', CONTINUES_ON_NEXT: 'يستمر في الصفحة التالية',
  },
  en: {
    TITLE: 'Admin access log', SUBTITLE: 'Every platform-admin access to agency data: who acted, in which agency, doing what, and when. Reads with no agency selected covered all agencies and show as "All agencies (none selected)" — they are agency-data reads, not a separate platform.', LOADING: 'Loading access log…', ERROR: 'The access log could not be loaded.', EMPTY: 'No access recorded yet.', REFRESH: 'Refresh', APPLY: 'Apply filters', CLEAR: 'Clear', AGENCY: 'Agency', AGENCY_ALL: 'All agencies', AGENCY_PLATFORM_WIDE: 'All agencies (none selected)', ACTOR: 'Actor', ACTOR_PLACEHOLDER: 'Admin user id', ACTION: 'Action', ACTION_PLACEHOLDER: 'e.g. car: or agency:readExpenses', DATE: 'Date', METHOD: 'Method', PATH: 'Path', PLATFORM_WIDE: 'All agencies (none selected)', PREV: 'Previous', NEXT: 'Next', PAGE: 'Page', OF: 'of',
    REPEATS: '×{count} repeats', LABEL_WHATSAPP_QUEUE: 'WhatsApp payment queue (polling read)', LABEL_PENDING_REFUNDS: 'Pending refunds (polling read)', LABEL_OVERDUE_PAYMENTS: 'Overdue payments (read)', LABEL_APPROVALS: 'Approvals (read)', LABEL_DELIVERY_LOG: 'Notification delivery log (read)',
    CONTINUES_FROM_PREV: 'continues from previous page', CONTINUES_ON_NEXT: 'continues on next page',
  },
  es: {
    TITLE: 'Registro de acceso de admin', SUBTITLE: 'Cada acceso de un administrador de la plataforma a los datos de una agencia: quién actuó, en qué agencia, qué hizo y cuándo. Las lecturas sin agencia seleccionada cubrían todas las agencias y se muestran como «Todas las agencias (ninguna seleccionada)»: son lecturas de datos de agencias, no una plataforma separada.', LOADING: 'Cargando registro…', ERROR: 'No se pudo cargar el registro.', EMPTY: 'Aún no hay accesos registrados.', REFRESH: 'Actualizar', APPLY: 'Aplicar filtros', CLEAR: 'Limpiar', AGENCY: 'Agencia', AGENCY_ALL: 'Todas las agencias', AGENCY_PLATFORM_WIDE: 'Todas las agencias (ninguna seleccionada)', ACTOR: 'Actor', ACTOR_PLACEHOLDER: 'ID del administrador', ACTION: 'Acción', ACTION_PLACEHOLDER: 'p. ej. car: o agency:readExpenses', DATE: 'Fecha', METHOD: 'Método', PATH: 'Ruta', PLATFORM_WIDE: 'Todas las agencias (ninguna seleccionada)', PREV: 'Anterior', NEXT: 'Siguiente', PAGE: 'Página', OF: 'de',
    REPEATS: '×{count} repeticiones', LABEL_WHATSAPP_QUEUE: 'Cola de pagos WhatsApp (lectura repetida)', LABEL_PENDING_REFUNDS: 'Reembolsos pendientes (lectura repetida)', LABEL_OVERDUE_PAYMENTS: 'Pagos vencidos (lectura)', LABEL_APPROVALS: 'Aprobaciones (lectura)', LABEL_DELIVERY_LOG: 'Registro de envíos de notificaciones (lectura)',
    CONTINUES_FROM_PREV: 'continúa de la página anterior', CONTINUES_ON_NEXT: 'continúa en la página siguiente',
  },
})

langHelper.setLanguage(strings)
export { strings }
