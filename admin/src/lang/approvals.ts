import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  en: {
    TITLE: 'Approvals', SUBTITLE: 'Approval requests awaiting a decision, and past decisions. Pending requests block the item until approved — refunds, discounts, price overrides and manual charges of 10,000 MAD or more need approval by the agency manager or owner, Staff cannot approve their own request — the owner decides. The owner may approve their own, recorded as owner self-approval.', AGENCY: 'Agency', ALL_AGENCIES: 'All agencies', REFRESH: 'Refresh', LOADING: 'Loading approvals…', ERROR: 'Approvals could not be loaded.', EMPTY: 'No approval requests.', SUBJECT: 'Subject', SUBJECT_TYPE: 'Type', TYPE_INVOICE: 'Invoice', TYPE_CONTRACT_CHARGE: 'Contract charge', TYPE_RENTAL_PAYMENT: 'Refund (manual payment)', TYPE_BOOKING: 'Price override / discount', TYPE_CASH_SESSION_CLOSE: 'Cash session close', TYPE_BOOKING_CANCEL: 'Booking cancellation', AMOUNT: 'Amount', STATUS: 'Status', PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', REQUESTED_BY: 'Requested by', REQUESTED_AT: 'Requested on', DECIDED_BY: 'Decided by', DECIDED_AT: 'Decided on', REASON: 'Reason', DECISION_REASON: 'Decision reason (optional)', APPROVE: 'Approve', REJECT: 'Reject', NEW_TITLE: 'New approval request', CREATE: 'Create request', ACTION_ERROR: 'The action could not be completed.', ALL: 'All', PREVIOUS: 'Previous', NEXT: 'Next', SHOWING: 'Showing',

    SELF_APPROVE: 'You requested this — the owner must decide. You can still reject (withdraw) it yourself.', OWNER_SELF_APPROVE: 'You requested this. As owner you can approve it yourself — it is recorded as owner self-approval.', APPROVE_OWN: 'Approve my request', SELF_APPROVED_LABEL: 'Self-approved by owner', WAITING_OWNER_MANAGER: 'Waiting for the owner or manager to approve.', WAITING_OWNER_MANAGER_OWN: 'Your request is waiting for the owner or manager to approve.',
    CONFIRM_APPROVE_BODY: 'Approve {subject} for {amount}? The blocked action will proceed.',
    CONFIRM_REJECT_BODY: 'Reject {subject} for {amount}? The blocked action will not proceed.',
    APPROVED_OK: 'Approval recorded — the action can proceed.',
    REJECTED_OK: 'Rejection recorded.',
    EMPTY_PENDING: 'No pending approvals — new requests appear here. Switch the filter to see past decisions.',
  },
  fr: {
    TITLE: 'Approbations', SUBTITLE: 'Demandes d’approbation en attente de décision et décisions passées. Les demandes en attente bloquent l’élément jusqu’à son approbation — les remboursements, remises, dérogations de prix et frais manuels de 10 000 MAD ou plus doivent être approuvés par le responsable ou le propriétaire de l’agence, Le personnel ne peut pas approuver sa propre demande — le propriétaire décide. Le propriétaire peut approuver la sienne, enregistré comme auto-approbation du propriétaire.', AGENCY: 'Agence', ALL_AGENCIES: 'Toutes les agences', REFRESH: 'Actualiser', LOADING: 'Chargement des approbations…', ERROR: 'Les approbations n’ont pas pu être chargées.', EMPTY: 'Aucune demande d’approbation.', SUBJECT: 'Objet', SUBJECT_TYPE: 'Type', TYPE_INVOICE: 'Facture', TYPE_CONTRACT_CHARGE: 'Frais de contrat', TYPE_RENTAL_PAYMENT: 'Remboursement (paiement manuel)', TYPE_BOOKING: 'Dérogation de prix / remise', TYPE_CASH_SESSION_CLOSE: 'Clôture de session de caisse', TYPE_BOOKING_CANCEL: 'Annulation de réservation', AMOUNT: 'Montant', STATUS: 'Statut', PENDING: 'En attente', APPROVED: 'Approuvé', REJECTED: 'Rejeté', REQUESTED_BY: 'Demandé par', REQUESTED_AT: 'Demandé le', DECIDED_BY: 'Décidé par', DECIDED_AT: 'Décidé le', REASON: 'Motif', DECISION_REASON: 'Motif de la décision (facultatif)', APPROVE: 'Approuver', REJECT: 'Rejeter', NEW_TITLE: 'Nouvelle demande d’approbation', CREATE: 'Créer la demande', ACTION_ERROR: 'L’action n’a pas pu être effectuée.', ALL: 'Tous', PREVIOUS: 'Précédent', NEXT: 'Suivant', SHOWING: 'Affichage',

    SELF_APPROVE: 'Vous avez fait cette demande — le propriétaire doit décider. Vous pouvez toujours la rejeter (retirer) vous-même.', OWNER_SELF_APPROVE: 'Vous avez fait cette demande. En tant que propriétaire, vous pouvez l’approuver vous-même — enregistré comme auto-approbation du propriétaire.', APPROVE_OWN: 'Approuver ma demande', SELF_APPROVED_LABEL: 'Auto-approuvé par le propriétaire', WAITING_OWNER_MANAGER: 'En attente d’approbation du propriétaire ou du responsable.', WAITING_OWNER_MANAGER_OWN: 'Votre demande est en attente d’approbation du propriétaire ou du responsable.',
    CONFIRM_APPROVE_BODY: 'Approuver {subject} pour {amount} ? L’action bloquée pourra continuer.',
    CONFIRM_REJECT_BODY: 'Rejeter {subject} pour {amount} ? L’action bloquée ne continuera pas.',
    APPROVED_OK: 'Approbation enregistrée — l’action peut continuer.',
    REJECTED_OK: 'Rejet enregistré.',
    EMPTY_PENDING: 'Aucune approbation en attente — les nouvelles demandes apparaissent ici. Changez le filtre pour voir les décisions passées.',
  },
  ar: {
    TITLE: 'الموافقات', SUBTITLE: 'طلبات الموافقة بانتظار القرار والقرارات السابقة. الطلبات المعلقة تحظر العنصر حتى الموافقة — الاستردادات والخصومات وتجاوزات الأسعار والرسوم اليدوية بقيمة 10,000 درهم أو أكثر تحتاج موافقة مدير الوكالة أو المالك، لا يمكن للموظفين الموافقة على طلبهم — المالك يقرر. يمكن للمالك الموافقة على طلبه، ويُسجَّل كموافقة ذاتية للمالك.', AGENCY: 'الوكالة', ALL_AGENCIES: 'جميع الوكالات', REFRESH: 'تحديث', LOADING: 'جار تحميل الموافقات…', ERROR: 'تعذر تحميل الموافقات.', EMPTY: 'لا توجد طلبات موافقة.', SUBJECT: 'الموضوع', SUBJECT_TYPE: 'النوع', TYPE_INVOICE: 'فاتورة', TYPE_CONTRACT_CHARGE: 'رسوم العقد', TYPE_RENTAL_PAYMENT: 'استرداد (دفعة يدوية)', TYPE_BOOKING: 'تجاوز السعر / خصم', TYPE_CASH_SESSION_CLOSE: 'إغلاق جلسة الصندوق', TYPE_BOOKING_CANCEL: 'إلغاء الحجز', AMOUNT: 'المبلغ', STATUS: 'الحالة', PENDING: 'قيد الانتظار', APPROVED: 'تمت الموافقة', REJECTED: 'مرفوض', REQUESTED_BY: 'مقدّم الطلب', REQUESTED_AT: 'تاريخ الطلب', DECIDED_BY: 'صاحب القرار', DECIDED_AT: 'تاريخ القرار', REASON: 'السبب', DECISION_REASON: 'سبب القرار (اختياري)', APPROVE: 'موافقة', REJECT: 'رفض', NEW_TITLE: 'طلب موافقة جديد', CREATE: 'إنشاء الطلب', ACTION_ERROR: 'تعذر إتمام الإجراء.', ALL: 'الكل', PREVIOUS: 'السابق', NEXT: 'التالي', SHOWING: 'عرض',

    SELF_APPROVE: 'أنت من طلب هذا — يجب أن يقرر المالك. يمكنك رفضه (سحبه) بنفسك.', OWNER_SELF_APPROVE: 'أنت من طلب هذا. بصفتك المالك يمكنك الموافقة عليه بنفسك — يُسجَّل كموافقة ذاتية للمالك.', APPROVE_OWN: 'الموافقة على طلبي', SELF_APPROVED_LABEL: 'موافقة ذاتية من المالك', WAITING_OWNER_MANAGER: 'بانتظار موافقة المالك أو المدير.', WAITING_OWNER_MANAGER_OWN: 'طلبك بانتظار موافقة المالك أو المدير.',
    CONFIRM_APPROVE_BODY: 'الموافقة على {subject} بمبلغ {amount}؟ سيستمر الإجراء المحظور.',
    CONFIRM_REJECT_BODY: 'رفض {subject} بمبلغ {amount}؟ لن يستمر الإجراء المحظور.',
    APPROVED_OK: 'سُجّلت الموافقة — يمكن أن يستمر الإجراء.',
    REJECTED_OK: 'سُجّل الرفض.',
    EMPTY_PENDING: 'لا موافقات معلقة — تظهر الطلبات الجديدة هنا. غيّر المرشح لرؤية القرارات السابقة.',
  },
  es: {
    TITLE: 'Aprobaciones', SUBTITLE: 'Solicitudes de aprobación pendientes de decisión y decisiones pasadas. Las pendientes bloquean el elemento hasta aprobarse: reembolsos, descuentos, precios especiales y cargos manuales de 10.000 MAD o más necesitan la aprobación del gerente o propietario, El personal no puede aprobar su propia solicitud: decide el propietario. El propietario puede aprobar la suya, registrado como autoaprobación del propietario.', AGENCY: 'Agencia', ALL_AGENCIES: 'Todas las agencias', REFRESH: 'Actualizar', LOADING: 'Cargando aprobaciones…', ERROR: 'No se pudieron cargar las aprobaciones.', EMPTY: 'No hay solicitudes de aprobación.', SUBJECT: 'Asunto', SUBJECT_TYPE: 'Tipo', TYPE_INVOICE: 'Factura', TYPE_CONTRACT_CHARGE: 'Cargo de contrato', TYPE_RENTAL_PAYMENT: 'Reembolso (pago manual)', TYPE_BOOKING: 'Precio especial / descuento', TYPE_CASH_SESSION_CLOSE: 'Cierre de sesión de caja', TYPE_BOOKING_CANCEL: 'Cancelación de reserva', AMOUNT: 'Importe', STATUS: 'Estado', PENDING: 'Pendiente', APPROVED: 'Aprobado', REJECTED: 'Rechazado', REQUESTED_BY: 'Solicitado por', REQUESTED_AT: 'Solicitado el', DECIDED_BY: 'Decidido por', DECIDED_AT: 'Decidido el', REASON: 'Motivo', DECISION_REASON: 'Motivo de la decisión (opcional)', APPROVE: 'Aprobar', REJECT: 'Rechazar', NEW_TITLE: 'Nueva solicitud de aprobación', CREATE: 'Crear solicitud', ACTION_ERROR: 'No se pudo completar la acción.', ALL: 'Todos', PREVIOUS: 'Anterior', NEXT: 'Siguiente', SHOWING: 'Mostrando',

    SELF_APPROVE: 'Usted lo solicitó: debe decidir el propietario. Aún puede rechazarla (retirarla) usted mismo.', OWNER_SELF_APPROVE: 'Usted lo solicitó. Como propietario puede aprobarla usted mismo: se registra como autoaprobación del propietario.', APPROVE_OWN: 'Aprobar mi solicitud', SELF_APPROVED_LABEL: 'Autoaprobado por el propietario', WAITING_OWNER_MANAGER: 'En espera de la aprobación del propietario o gerente.', WAITING_OWNER_MANAGER_OWN: 'Su solicitud está en espera de la aprobación del propietario o gerente.',
    CONFIRM_APPROVE_BODY: '¿Aprobar {subject} por {amount}? La acción bloqueada continuará.',
    CONFIRM_REJECT_BODY: '¿Rechazar {subject} por {amount}? La acción bloqueada no continuará.',
    APPROVED_OK: 'Aprobación registrada: la acción puede continuar.',
    REJECTED_OK: 'Rechazo registrado.',
    EMPTY_PENDING: 'Sin aprobaciones pendientes: las nuevas aparecen aquí. Cambie el filtro para ver decisiones pasadas.',
  },
})

langHelper.setLanguage(strings)
export { strings }
