import type { NextFunction, Request, Response } from 'express'
import { resolveRequestLanguage } from './apiError'

// R23 — backend error i18n sweep. Inventory (2026-12-14): 625 distinct
// literal error strings at 963 `res.status(4xx/5xx).send(...)` sites,
// plus dynamic bodies (err.message, trashedMessage, tForRequest(req, 'ERROR')).
// Rewriting every call site would break the clients and tests that
// match the English bodies, so localization happens in ONE middleware:
//   - en / unknown language: response is byte-for-byte unchanged
//     (existing tests and English regex mapping keep working);
//   - fr / ar / es: an error body (string, or { message }) becomes
//     { message: <localized>, code: <stable code> }, preserving any
//     other fields. No raw English reaches a fr/ar/es UI: exact and
//     pattern translations cover the user-facing majority, and the
//     long tail falls back to a localized generic per status (the
//     CODE: prefix, when present, is kept as `code` for support).
// Language resolution reuses R22's resolveRequestLanguage
// (:language param, ?lang=, Accept-Language from the app language).

export type Lang = 'fr' | 'ar' | 'es'
type Triple = [string, string, string] // fr, ar, es

const LANG_INDEX: Record<Lang, number> = { fr: 0, ar: 1, es: 2 }

const GENERIC: Record<string, Triple> = {
  '400': ['Demande invalide. Vérifiez les informations saisies.', 'طلب غير صالح. تحقق من المعلومات المدخلة.', 'Solicitud no válida. Comprueba los datos introducidos.'],
  '401': ['Session expirée ou non autorisée. Reconnectez-vous.', 'انتهت الجلسة أو غير مصرح بها. سجل الدخول مجددا.', 'Sesión caducada o no autorizada. Inicia sesión de nuevo.'],
  '403': ['Action non autorisée.', 'إجراء غير مسموح به.', 'Acción no permitida.'],
  '404': ['Introuvable.', 'غير موجود.', 'No encontrado.'],
  '409': ['Conflit : cette action n’est plus possible dans l’état actuel. Rechargez et réessayez.', 'تعارض: لم يعد هذا الإجراء ممكنا في الحالة الحالية. أعد التحميل وحاول مجددا.', 'Conflicto: esta acción ya no es posible en el estado actual. Recarga e inténtalo de nuevo.'],
  '410': ['Cette ressource a expiré.', 'انتهت صلاحية هذا المورد.', 'Este recurso ha caducado.'],
  '413': ['Fichier ou demande trop volumineux.', 'الملف أو الطلب كبير جدا.', 'Archivo o solicitud demasiado grande.'],
  '429': ['Trop de demandes. Réessayez plus tard.', 'طلبات كثيرة جدا. حاول لاحقا.', 'Demasiadas solicitudes. Inténtalo más tarde.'],
  '5xx': ['Erreur interne. Réessayez ; si le problème persiste, contactez le support.', 'خطأ داخلي. حاول مجددا؛ وإذا استمرت المشكلة اتصل بالدعم.', 'Error interno. Inténtalo de nuevo; si persiste, contacta con soporte.'],
}

const genericFor = (status: number, lang: Lang): string => {
  const key = status >= 500 ? '5xx' : String(status)
  return (GENERIC[key] || GENERIC['400'])[LANG_INDEX[lang]]
}

// Noun phrases for the "Invalid X" / "X not found" / "X is required"
// patterns. Format is "Valeur invalide : <noun>" so gender/plural of
// the noun never breaks the sentence.
const NOUNS: Record<string, Triple> = {
  'actor filter': ['filtre d’acteur', 'مرشح الفاعل', 'filtro de actor'],
  'agency filter': ['filtre d’agence', 'مرشح الوكالة', 'filtro de agencia'],
  agent: ['agent', 'الوكيل', 'agente'],
  'amend-request decision': ['décision de demande de modification', 'قرار طلب التعديل', 'decisión de solicitud de modificación'],
  'approval request': ['demande d’approbation', 'طلب الموافقة', 'solicitud de aprobación'],
  'approval subject': ['objet d’approbation', 'موضوع الموافقة', 'objeto de aprobación'],
  'avatar destination': ['destination de l’avatar', 'وجهة الصورة', 'destino del avatar'],
  'avatar file type': ['type de fichier avatar', 'نوع ملف الصورة', 'tipo de archivo de avatar'],
  'avatar filename': ['nom de fichier avatar', 'اسم ملف الصورة', 'nombre de archivo de avatar'],
  'avatar path': ['chemin de l’avatar', 'مسار الصورة', 'ruta del avatar'],
  'bank details': ['coordonnées bancaires', 'البيانات البنكية', 'datos bancarios'],
  'bank session link': ['lien de session bancaire', 'رابط الجلسة البنكية', 'enlace de sesión bancaria'],
  booking: ['réservation', 'الحجز', 'reserva'],
  'booking customer': ['client de la réservation', 'زبون الحجز', 'cliente de la reserva'],
  'booking filter': ['filtre de réservation', 'مرشح الحجز', 'filtro de reserva'],
  'booking id': ['identifiant de réservation', 'معرف الحجز', 'identificador de reserva'],
  'booking ids': ['identifiants de réservation', 'معرفات الحجز', 'identificadores de reserva'],
  'booking or agency scope': ['périmètre réservation ou agence', 'نطاق الحجز أو الوكالة', 'ámbito de reserva o agencia'],
  'cancel-request decision': ['décision de demande d’annulation', 'قرار طلب الإلغاء', 'decisión de solicitud de cancelación'],
  car: ['véhicule', 'السيارة', 'vehículo'],
  'car document file type': ['type de document véhicule', 'نوع وثيقة السيارة', 'tipo de documento del vehículo'],
  'car filter': ['filtre véhicule', 'مرشح السيارة', 'filtro de vehículo'],
  'car image file type': ['type d’image véhicule', 'نوع صورة السيارة', 'tipo de imagen del vehículo'],
  'cash account': ['compte caisse', 'حساب الصندوق', 'cuenta de caja'],
  'cash account filter': ['filtre compte caisse', 'مرشح حساب الصندوق', 'filtro de cuenta de caja'],
  'cash movement': ['mouvement de caisse', 'حركة الصندوق', 'movimiento de caja'],
  'cash movement confirmation': ['confirmation de mouvement de caisse', 'تأكيد حركة الصندوق', 'confirmación de movimiento de caja'],
  'cash movement direction filter': ['filtre sens du mouvement', 'مرشح اتجاه الحركة', 'filtro de dirección del movimiento'],
  'cash movement source filter': ['filtre source du mouvement', 'مرشح مصدر الحركة', 'filtro de origen del movimiento'],
  'cash movement status filter': ['filtre statut du mouvement', 'مرشح حالة الحركة', 'filtro de estado del movimiento'],
  'cash session': ['session de caisse', 'جلسة الصندوق', 'sesión de caja'],
  'cash session link': ['lien de session de caisse', 'رابط جلسة الصندوق', 'enlace de sesión de caja'],
  'cash session status filter': ['filtre statut de session', 'مرشح حالة الجلسة', 'filtro de estado de sesión'],
  'cash transfer': ['transfert de caisse', 'تحويل الصندوق', 'transferencia de caja'],
  'category filter': ['filtre catégorie', 'مرشح الفئة', 'filtro de categoría'],
  'charge decision': ['décision de frais', 'قرار الرسوم', 'decisión de cargo'],
  'checkout payment selection': ['sélection de paiement', 'اختيار الدفع', 'selección de pago'],
  'client document file type': ['type de document client', 'نوع وثيقة الزبون', 'tipo de documento del cliente'],
  'client filter': ['filtre client', 'مرشح الزبون', 'filtro de cliente'],
  'commission value': ['valeur de commission', 'قيمة العمولة', 'valor de comisión'],
  contract: ['contrat', 'العقد', 'contrato'],
  'contract charge': ['frais de contrat', 'رسوم العقد', 'cargo del contrato'],
  'contract file': ['fichier contrat', 'ملف العقد', 'archivo del contrato'],
  'contract file type': ['type de fichier contrat', 'نوع ملف العقد', 'tipo de archivo del contrato'],
  'contract lifecycle transition': ['transition du contrat', 'انتقال العقد', 'transición del contrato'],
  'contract or file': ['contrat ou fichier', 'العقد أو الملف', 'contrato o archivo'],
  'counted balance': ['solde compté', 'الرصيد المحسوب', 'saldo contado'],
  'country agency': ['agence du pays', 'وكالة البلد', 'agencia del país'],
  'dashboard request': ['demande tableau de bord', 'طلب لوحة التحكم', 'solicitud del panel'],
  decision: ['décision', 'القرار', 'decisión'],
  'delivery channel': ['canal d’envoi', 'قناة الإرسال', 'canal de envío'],
  'deposit disposition': ['disposition de la caution', 'تصرف مبلغ الضمان', 'disposición de la fianza'],
  'deposit settlement': ['règlement de la caution', 'تسوية مبلغ الضمان', 'liquidación de la fianza'],
  'document reference': ['référence de document', 'مرجع الوثيقة', 'referencia de documento'],
  'document status': ['statut du document', 'حالة الوثيقة', 'estado del documento'],
  'draft invoice void': ['annulation de brouillon de facture', 'إلغاء مسودة الفاتورة', 'anulación de borrador de factura'],
  driver: ['conducteur', 'السائق', 'conductor'],
  'driver information': ['informations du conducteur', 'معلومات السائق', 'información del conductor'],
  'email notification categories': ['catégories de notification e-mail', 'فئات إشعارات البريد', 'categorías de notificación por correo'],
  'expense date filter': ['filtre date de dépense', 'مرشح تاريخ المصروف', 'filtro de fecha de gasto'],
  'expense payment': ['paiement de dépense', 'دفع المصروف', 'pago de gasto'],
  'expense type filter': ['filtre type de dépense', 'مرشح نوع المصروف', 'filtro de tipo de gasto'],
  expiryDate: ['date d’expiration', 'تاريخ الانتهاء', 'fecha de caducidad'],
  file: ['fichier', 'الملف', 'archivo'],
  'file extension': ['extension de fichier', 'امتداد الملف', 'extensión de archivo'],
  filename: ['nom de fichier', 'اسم الملف', 'nombre de archivo'],
  'gallery image reference': ['référence d’image de galerie', 'مرجع صورة المعرض', 'referencia de imagen de galería'],
  'garage.expectedBack': ['date de retour garage', 'تاريخ عودة المرآب', 'fecha de vuelta del taller'],
  'image destination': ['destination de l’image', 'وجهة الصورة', 'destino de la imagen'],
  'image filename': ['nom de fichier image', 'اسم ملف الصورة', 'nombre de archivo de imagen'],
  'image path': ['chemin de l’image', 'مسار الصورة', 'ruta de la imagen'],
  'image type': ['type d’image', 'نوع الصورة', 'tipo de imagen'],
  inspection: ['inspection', 'الفحص', 'inspección'],
  invoice: ['facture', 'الفاتورة', 'factura'],
  'invoice status filter': ['filtre statut facture', 'مرشح حالة الفاتورة', 'filtro de estado de factura'],
  'invoice void': ['annulation de facture', 'إلغاء الفاتورة', 'anulación de factura'],
  'issued invoice': ['facture émise', 'الفاتورة الصادرة', 'factura emitida'],
  keyword: ['mot-clé', 'الكلمة المفتاحية', 'palabra clave'],
  'license destination': ['destination du permis', 'وجهة الرخصة', 'destino de la licencia'],
  'license file type': ['type de fichier permis', 'نوع ملف الرخصة', 'tipo de archivo de licencia'],
  'license filename': ['nom de fichier permis', 'اسم ملف الرخصة', 'nombre de archivo de licencia'],
  'license path': ['chemin du permis', 'مسار الرخصة', 'ruta de la licencia'],
  licensePlate: ['immatriculation', 'لوحة الترقيم', 'matrícula'],
  location: ['lieu', 'الموقع', 'ubicación'],
  'location agency': ['agence du lieu', 'وكالة الموقع', 'agencia de la ubicación'],
  'location image file type': ['type d’image du lieu', 'نوع صورة الموقع', 'tipo de imagen de la ubicación'],
  'locations for supplier': ['lieux de l’agence', 'مواقع الوكالة', 'ubicaciones de la agencia'],
  'maintenance category': ['catégorie de maintenance', 'فئة الصيانة', 'categoría de mantenimiento'],
  'maintenance expense': ['dépense de maintenance', 'مصروف الصيانة', 'gasto de mantenimiento'],
  'maintenance schedule': ['planning de maintenance', 'جدول الصيانة', 'programa de mantenimiento'],
  'open bank session': ['session bancaire ouverte', 'جلسة بنكية مفتوحة', 'sesión bancaria abierta'],
  'open cash session': ['session de caisse ouverte', 'جلسة صندوق مفتوحة', 'sesión de caja abierta'],
  operationalStatus: ['statut opérationnel', 'الحالة التشغيلية', 'estado operativo'],
  'or expired file capability': ['accès fichier expiré', 'صلاحية ملف منتهية', 'acceso de archivo caducado'],
  'or expired license capability': ['accès permis expiré', 'صلاحية رخصة منتهية', 'acceso de licencia caducado'],
  parentLocation: ['lieu parent', 'الموقع الأصلي', 'ubicación principal'],
  parkingSpots: ['places de parking', 'أماكن الوقوف', 'plazas de aparcamiento'],
  'parkingSpots values': ['valeurs des places de parking', 'قيم أماكن الوقوف', 'valores de plazas de aparcamiento'],
  payment: ['paiement', 'الدفع', 'pago'],
  'payment confirmation': ['confirmation de paiement', 'تأكيد الدفع', 'confirmación de pago'],
  'payment date filter': ['filtre date de paiement', 'مرشح تاريخ الدفع', 'filtro de fecha de pago'],
  'payment entry': ['écriture de paiement', 'قيد الدفع', 'apunte de pago'],
  'payment purpose': ['objet du paiement', 'غرض الدفع', 'concepto del pago'],
  'payment purpose filter': ['filtre objet du paiement', 'مرشح غرض الدفع', 'filtro de concepto del pago'],
  'payment status filter': ['filtre statut du paiement', 'مرشح حالة الدفع', 'filtro de estado del pago'],
  'payment unlink': ['déliaison du paiement', 'فصل الدفع', 'desvinculación del pago'],
  'pickup location': ['lieu de prise en charge', 'موقع الاستلام', 'lugar de recogida'],
  quote: ['devis', 'عرض السعر', 'presupuesto'],
  'receipt content': ['contenu du reçu', 'محتوى الإيصال', 'contenido del recibo'],
  'receipt content type': ['type de contenu du reçu', 'نوع محتوى الإيصال', 'tipo de contenido del recibo'],
  'receipt file': ['fichier reçu', 'ملف الإيصال', 'archivo del recibo'],
  'receipt file type': ['type de fichier reçu', 'نوع ملف الإيصال', 'tipo de archivo del recibo'],
  'receivables filter': ['filtre créances', 'مرشح المستحقات', 'filtro de cuentas por cobrar'],
  'received amount': ['montant reçu', 'المبلغ المستلم', 'importe recibido'],
  recipient: ['destinataire', 'المستلم', 'destinatario'],
  reference: ['référence', 'المرجع', 'referencia'],
  reminder: ['rappel', 'التذكير', 'recordatorio'],
  'rental dates': ['dates de location', 'تواريخ الكراء', 'fechas de alquiler'],
  'rental payment': ['paiement de location', 'دفع الكراء', 'pago de alquiler'],
  'rental payment reversal': ['contre-passation du paiement', 'عكس الدفع', 'reversión del pago'],
  'report range': ['période du rapport', 'فترة التقرير', 'periodo del informe'],
  'report request': ['demande de rapport', 'طلب التقرير', 'solicitud de informe'],
  'service record': ['fiche d’entretien', 'سجل الخدمة', 'registro de servicio'],
  session: ['session', 'الجلسة', 'sesión'],
  settings: ['paramètres', 'الإعدادات', 'ajustes'],
  'settlement idempotency key': ['clé d’idempotence du règlement', 'مفتاح تسوية الدفع', 'clave de idempotencia de liquidación'],
  'settlement method': ['méthode de règlement', 'طريقة التسوية', 'método de liquidación'],
  'snapshot request': ['demande d’instantané', 'طلب اللقطة', 'solicitud de instantánea'],
  'stamp file type': ['type de fichier tampon', 'نوع ملف الختم', 'tipo de archivo del sello'],
  supplier: ['agence', 'الوكالة', 'agencia'],
  'supplier id': ['identifiant d’agence', 'معرف الوكالة', 'identificador de agencia'],
  'supplier search payload': ['recherche d’agence', 'بحث الوكالة', 'búsqueda de agencia'],
  'tax amount': ['montant de la taxe', 'مبلغ الضريبة', 'importe del impuesto'],
  'user ids': ['identifiants utilisateur', 'معرفات المستخدم', 'identificadores de usuario'],
  'user type': ['type d’utilisateur', 'نوع المستخدم', 'tipo de usuario'],
  vehicle: ['véhicule', 'السيارة', 'vehículo'],
  view: ['vue', 'العرض', 'vista'],
  'webhook request': ['demande webhook', 'طلب webhook', 'solicitud webhook'],
  'webhook signature': ['signature webhook', 'توقيع webhook', 'firma webhook'],
  'work order': ['ordre de travail', 'أمر العمل', 'orden de trabajo'],
}

// Exact translations for the high-frequency / money / booking / auth
// messages (key = English body, or the text after a CODE: prefix).
const EXACT: Record<string, Triple> = {
  Forbidden: ['Action non autorisée.', 'إجراء غير مسموح به.', 'Acción no permitida.'],
  'Forbidden: Access denied': ['Accès refusé.', 'تم رفض الوصول.', 'Acceso denegado.'],
  'Agency membership is required': ['Une appartenance à une agence est requise.', 'يلزم الانتماء إلى وكالة.', 'Se requiere pertenencia a una agencia.'],
  'Agency filter required': ['Filtre d’agence requis.', 'مرشح الوكالة مطلوب.', 'Filtro de agencia requerido.'],
  'Agency is required': ['Agence requise.', 'الوكالة مطلوبة.', 'Agencia requerida.'],
  'Agency access required': ['Accès agence requis.', 'يلزم وصول الوكالة.', 'Se requiere acceso de agencia.'],
  'Authentication required': ['Connexion requise.', 'يلزم تسجيل الدخول.', 'Inicio de sesión requerido.'],
  Unauthorized: ['Non autorisé. Reconnectez-vous.', 'غير مصرح. سجل الدخول مجددا.', 'No autorizado. Inicia sesión de nuevo.'],
  'Unauthorized!': ['Non autorisé. Reconnectez-vous.', 'غير مصرح. سجل الدخول مجددا.', 'No autorizado. Inicia sesión de nuevo.'],
  'No token provided!': ['Session manquante. Reconnectez-vous.', 'الجلسة مفقودة. سجل الدخول مجددا.', 'Sesión ausente. Inicia sesión de nuevo.'],
  'Insufficient agency permission': ['Permission agence insuffisante.', 'صلاحية الوكالة غير كافية.', 'Permiso de agencia insuficiente.'],
  'Require Admin Role!': ['Rôle administrateur requis.', 'يلزم دور المسؤول.', 'Se requiere rol de administrador.'],
  'Require Supplier or Admin Role!': ['Rôle agence ou administrateur requis.', 'يلزم دور الوكالة أو المسؤول.', 'Se requiere rol de agencia o administrador.'],
  'Require agency owner role': ['Rôle propriétaire d’agence requis.', 'يلزم دور مالك الوكالة.', 'Se requiere rol de propietario de agencia.'],
  'Require agency membership access': ['Accès membre d’agence requis.', 'يلزم وصول عضو الوكالة.', 'Se requiere acceso de miembro de agencia.'],
  'Staff account has no active agency membership': ['Ce compte employé n’a aucune appartenance active à une agence.', 'هذا الحساب ليس له انتماء نشط لوكالة.', 'Esta cuenta de empleado no tiene pertenencia activa a una agencia.'],
  'Staff account has ambiguous active agency memberships': ['Ce compte employé a plusieurs appartenances actives ambiguës.', 'هذا الحساب له انتماءات نشطة متعددة.', 'Esta cuenta de empleado tiene varias pertenencias activas ambiguas.'],
  'You must change your password before signing in.': ['Vous devez changer votre mot de passe avant de vous connecter.', 'يجب تغيير كلمة المرور قبل تسجيل الدخول.', 'Debes cambiar tu contraseña antes de iniciar sesión.'],
  'Password must be at least 8 characters long': ['Le mot de passe doit contenir au moins 8 caractères.', 'يجب أن تكون كلمة المرور 8 أحرف على الأقل.', 'La contraseña debe tener al menos 8 caracteres.'],
  'Password must be at least 10 characters long': ['Le mot de passe doit contenir au moins 10 caractères.', 'يجب أن تكون كلمة المرور 10 أحرف على الأقل.', 'La contraseña debe tener al menos 10 caracteres.'],
  'Password must be at most 72 characters long': ['Le mot de passe doit contenir au plus 72 caractères.', 'يجب ألا تتجاوز كلمة المرور 72 حرفًا.', 'La contraseña debe tener como máximo 72 caracteres.'],
  'Password is too common: choose a less predictable password': ['Ce mot de passe est trop courant : choisissez un mot de passe moins prévisible.', 'كلمة المرور شائعة جدًا: اختر كلمة مرور أقل قابلية للتنبؤ.', 'La contraseña es demasiado común: elija una contraseña menos predecible.'],
  'Password is not valid': ['Mot de passe invalide.', 'كلمة المرور غير صالحة.', 'Contraseña no válida.'],
  'Email already registered': ['E-mail déjà enregistré.', 'البريد مسجل مسبقا.', 'Correo ya registrado.'],
  'No file provided': ['Aucun fichier fourni.', 'لم يتم تقديم ملف.', 'No se proporcionó archivo.'],
  'Not found': ['Introuvable.', 'غير موجود.', 'No encontrado.'],
  'Invalid request body': ['Corps de demande invalide.', 'جسم الطلب غير صالح.', 'Cuerpo de solicitud no válido.'],
  'Request body too large': ['Demande trop volumineuse.', 'الطلب كبير جدا.', 'Solicitud demasiado grande.'],
  'Too many requests, please try again later.': ['Trop de demandes, réessayez plus tard.', 'طلبات كثيرة جدا، حاول لاحقا.', 'Demasiadas solicitudes, inténtalo más tarde.'],
  'Internal Error: ': ['Erreur interne.', 'خطأ داخلي.', 'Error interno.'],
  'Internal Error': ['Erreur interne.', 'خطأ داخلي.', 'Error interno.'],
  'Supplier Id not valid': ['Identifiant d’agence invalide.', 'معرف الوكالة غير صالح.', 'Identificador de agencia no válido.'],
  'Car Id not valid': ['Identifiant de véhicule invalide.', 'معرف السيارة غير صالح.', 'Identificador de vehículo no válido.'],
  'User id is not valid': ['Identifiant d’utilisateur invalide.', 'معرف المستخدم غير صالح.', 'Identificador de usuario no válido.'],
  'User Id not valid': ['Identifiant d’utilisateur invalide.', 'معرف المستخدم غير صالح.', 'Identificador de usuario no válido.'],
  'Language not valid': ['Langue invalide.', 'اللغة غير صالحة.', 'Idioma no válido.'],
  'This booking is trashed and cannot be modified. Restore it first.': ['Cette réservation est dans la corbeille et ne peut pas être modifiée. Restaurez-la d’abord.', 'هذا الحجز في المهملات ولا يمكن تعديله. استعده أولا.', 'Esta reserva está en la papelera y no puede modificarse. Restáurala primero.'],
  'This client is trashed and cannot be booked.': ['Ce client est dans la corbeille et ne peut pas réserver.', 'هذا الزبون في المهملات ولا يمكنه الحجز.', 'Este cliente está en la papelera y no puede reservar.'],
  'This client is blocked and cannot be booked.': ['Ce client est bloqué et ne peut pas réserver.', 'هذا الزبون محظور ولا يمكنه الحجز.', 'Este cliente está bloqueado y no puede reservar.'],
  'This car is in maintenance and cannot be booked.': ['Ce véhicule est en maintenance et ne peut pas être réservé.', 'هذه السيارة في الصيانة ولا يمكن حجزها.', 'Este vehículo está en mantenimiento y no puede reservarse.'],
  'This car is stopped and cannot be booked.': ['Ce véhicule est arrêté et ne peut pas être réservé.', 'هذه السيارة موقوفة ولا يمكن حجزها.', 'Este vehículo está detenido y no puede reservarse.'],
  'This car is not available for booking.': ['Ce véhicule n’est pas disponible à la réservation.', 'هذه السيارة غير متاحة للحجز.', 'Este vehículo no está disponible para reservar.'],
  'Booking is not awaiting payment': ['La réservation n’est pas en attente de paiement.', 'الحجز ليس في انتظار الدفع.', 'La reserva no está esperando pago.'],
  'No booking found for this reference and email': ['Aucune réservation trouvée pour cette référence et cet e-mail.', 'لم يتم العثور على حجز بهذا المرجع والبريد.', 'No se encontró reserva para esta referencia y correo.'],
  'No outstanding balance on this booking': ['Aucun solde restant sur cette réservation.', 'لا يوجد رصيد متبق على هذا الحجز.', 'Sin saldo pendiente en esta reserva.'],
  'The pickup date cannot be in the past.': ['La date de prise en charge ne peut pas être dans le passé.', 'لا يمكن أن يكون تاريخ الاستلام في الماضي.', 'La fecha de recogida no puede estar en el pasado.'],
  'This email belongs to an existing account. Sign in to that account, or correct the email address.': ['Cet e-mail appartient à un compte existant. Connectez-vous à ce compte ou corrigez l’e-mail.', 'هذا البريد يخص حسابا موجودا. سجل الدخول إليه أو صحح البريد.', 'Este correo pertenece a una cuenta existente. Inicia sesión en esa cuenta o corrige el correo.'],
  'This email belongs to an existing account, but the name or phone number does not match it. Sign in to that account, or correct the email address.': ['Cet e-mail appartient à un compte existant, mais le nom ou le téléphone ne correspond pas. Connectez-vous à ce compte ou corrigez l’e-mail.', 'هذا البريد يخص حسابا موجودا لكن الاسم أو الهاتف لا يطابقه. سجل الدخول إليه أو صحح البريد.', 'Este correo pertenece a una cuenta existente, pero el nombre o teléfono no coincide. Inicia sesión en esa cuenta o corrige el correo.'],
  'Sign in as the driver, or provide the driver details to check out.': ['Connectez-vous en tant que conducteur ou fournissez ses coordonnées pour continuer.', 'سجل الدخول كسائق أو قدم بياناته للمتابعة.', 'Inicia sesión como conductor o proporciona sus datos para continuar.'],
  'Driver does not meet the minimum age requirement': ['Le conducteur n’a pas l’âge minimum requis.', 'السائق لا يستوفي الحد الأدنى للعمر.', 'El conductor no cumple la edad mínima.'],
  'Pick-up and drop-off locations must be available for this vehicle': ['Les lieux de prise en charge et de retour doivent être disponibles pour ce véhicule.', 'يجب أن تكون مواقع الاستلام والتسليم متاحة لهذه السيارة.', 'Los lugares de recogida y devolución deben estar disponibles para este vehículo.'],
  'The selected deposit payment is not available': ['Le paiement de caution sélectionné n’est pas disponible.', 'دفع مبلغ الضمان المختار غير متاح.', 'El pago de fianza seleccionado no está disponible.'],
  'The selected checkout amount must be greater than zero': ['Le montant sélectionné doit être supérieur à zéro.', 'يجب أن يكون المبلغ المختار أكبر من صفر.', 'El importe seleccionado debe ser mayor que cero.'],
  'Currency conversion is temporarily unavailable; please retry checkout': ['Conversion de devise temporairement indisponible ; réessayez.', 'تحويل العملة غير متاح مؤقتا؛ حاول مجددا.', 'Conversión de moneda no disponible temporalmente; inténtalo de nuevo.'],
  'Pay later is not available for this agency': ['Le paiement différé n’est pas disponible pour cette agence.', 'الدفع لاحقا غير متاح لهذه الوكالة.', 'El pago aplazado no está disponible para esta agencia.'],
  'Unsupported checkout payment flow': ['Mode de paiement non pris en charge.', 'طريقة دفع غير مدعومة.', 'Flujo de pago no compatible.'],
  'Booking hold expired; the payment can no longer be taken online': ['La réservation temporaire a expiré ; le paiement en ligne n’est plus possible.', 'انتهى الحجز المؤقت؛ لم يعد الدفع عبر الإنترنت ممكنا.', 'La reserva temporal caducó; ya no se puede pagar en línea.'],
  'Booking expired; the payment was refunded': ['Réservation expirée ; le paiement a été remboursé.', 'انتهى الحجز؛ تم استرداد الدفع.', 'Reserva caducada; el pago fue reembolsado.'],
  'Booking unavailable; the payment was refunded': ['Réservation indisponible ; le paiement a été remboursé.', 'الحجز غير متاح؛ تم استرداد الدفع.', 'Reserva no disponible; el pago fue reembolsado.'],
  'Payment was already refunded; the booking was not confirmed. Support review is required.': ['Paiement déjà remboursé ; réservation non confirmée. Vérification du support requise.', 'تم استرداد الدفع مسبقا؛ لم يتم تأكيد الحجز. يلزم تدخل الدعم.', 'Pago ya reembolsado; reserva no confirmada. Se requiere revisión de soporte.'],
  'Payment provider unavailable; support review is required': ['Prestataire de paiement indisponible ; vérification du support requise.', 'مزود الدفع غير متاح؛ يلزم تدخل الدعم.', 'Proveedor de pago no disponible; se requiere revisión de soporte.'],
  'Unable to download document': ['Impossible de télécharger le document.', 'تعذر تنزيل الوثيقة.', 'No se pudo descargar el documento.'],
  'Counter agents cannot confirm payment entries': ['Les agents de comptoir ne peuvent pas confirmer les paiements.', 'لا يمكن لموظفي المكتب تأكيد الدفعات.', 'Los agentes de mostrador no pueden confirmar pagos.'],
  'Counter agents cannot record debit entries': ['Les agents de comptoir ne peuvent pas enregistrer de débits.', 'لا يمكن لموظفي المكتب تسجيل الخصومات.', 'Los agentes de mostrador no pueden registrar débitos.'],
  'Counter agents cannot reverse credit entries': ['Les agents de comptoir ne peuvent pas contre-passer les crédits.', 'لا يمكن لموظفي المكتب عكس الدفعات.', 'Los agentes de mostrador no pueden revertir créditos.'],
  'Counter agents cannot reject payment entries': ['Les agents de comptoir ne peuvent pas rejeter les paiements.', 'لا يمكن لموظفي المكتب رفض الدفعات.', 'Los agentes de mostrador no pueden rechazar pagos.'],
  'Counter agents cannot edit debit entries': ['Les agents de comptoir ne peuvent pas modifier les débits.', 'لا يمكن لموظفي المكتب تعديل الخصومات.', 'Los agentes de mostrador no pueden editar débitos.'],
  'Counter agents cannot delete debit entries': ['Les agents de comptoir ne peuvent pas supprimer les débits.', 'لا يمكن لموظفي المكتب حذف الخصومات.', 'Los agentes de mostrador no pueden eliminar débitos.'],
  'Only a pending payment entry can be edited': ['Seul un paiement en attente peut être modifié.', 'يمكن تعديل الدفع المعلق فقط.', 'Solo puede editarse un pago pendiente.'],
  'Only a pending payment entry can be deleted': ['Seul un paiement en attente peut être supprimé.', 'يمكن حذف الدفع المعلق فقط.', 'Solo puede eliminarse un pago pendiente.'],
  'Only a pending payment entry can be confirmed': ['Seul un paiement en attente peut être confirmé.', 'يمكن تأكيد الدفع المعلق فقط.', 'Solo puede confirmarse un pago pendiente.'],
  'Only a pending cash entry can be confirmed': ['Seule une écriture de caisse en attente peut être confirmée.', 'يمكن تأكيد قيد الصندوق المعلق فقط.', 'Solo puede confirmarse un apunte de caja pendiente.'],
  'This payment is already linked to a cash session': ['Ce paiement est déjà lié à une session de caisse.', 'هذا الدفع مرتبط مسبقا بجلسة صندوق.', 'Este pago ya está vinculado a una sesión de caja.'],
  'This payment is already linked to a bank session': ['Ce paiement est déjà lié à une session bancaire.', 'هذا الدفع مرتبط مسبقا بجلسة بنكية.', 'Este pago ya está vinculado a una sesión bancaria.'],
  'Cash session currency does not match the payment currency': ['La devise de la session de caisse ne correspond pas au paiement.', 'عملة جلسة الصندوق لا تطابق الدفع.', 'La moneda de la sesión de caja no coincide con el pago.'],
  'Bank session currency does not match the payment currency': ['La devise de la session bancaire ne correspond pas au paiement.', 'عملة الجلسة البنكية لا تطابق الدفع.', 'La moneda de la sesión bancaria no coincide con el pago.'],
  'Cash payment could not be linked to the cash session': ['Le paiement en espèces n’a pas pu être lié à la session.', 'تعذر ربط الدفع النقدي بجلسة الصندوق.', 'El pago en efectivo no pudo vincularse a la sesión.'],
  'Bank payment could not be linked to the bank session': ['Le paiement bancaire n’a pas pu être lié à la session.', 'تعذر ربط الدفع البنكي بالجلسة.', 'El pago bancario no pudo vincularse a la sesión.'],
  'An open cash session already exists': ['Une session de caisse ouverte existe déjà.', 'توجد جلسة صندوق مفتوحة مسبقا.', 'Ya existe una sesión de caja abierta.'],
  'Cash session is not closed': ['La session de caisse n’est pas fermée.', 'جلسة الصندوق ليست مغلقة.', 'La sesión de caja no está cerrada.'],
  'Cash session not found': ['Session de caisse introuvable.', 'جلسة الصندوق غير موجودة.', 'Sesión de caja no encontrada.'],
  'No cash session is open. Open a cash session first, then record the payment.': ['Aucune session de caisse ouverte. Ouvrez-en une puis enregistrez le paiement.', 'لا توجد جلسة صندوق مفتوحة. افتح جلسة ثم سجل الدفع.', 'No hay sesión de caja abierta. Abre una y luego registra el pago.'],
  'An active invoice already exists for this contract': ['Une facture active existe déjà pour ce contrat.', 'توجد فاتورة نشطة مسبقا لهذا العقد.', 'Ya existe una factura activa para este contrato.'],
  'Only draft invoices can be issued': ['Seules les factures brouillon peuvent être émises.', 'يمكن إصدار مسودات الفواتير فقط.', 'Solo pueden emitirse facturas en borrador.'],
  'Invoice PDF is available only for issued invoices': ['Le PDF n’est disponible que pour les factures émises.', 'ملف PDF متاح للفواتير الصادرة فقط.', 'El PDF solo está disponible para facturas emitidas.'],
  'Payment is already linked to this invoice': ['Le paiement est déjà lié à cette facture.', 'الدفع مرتبط مسبقا بهذه الفاتورة.', 'El pago ya está vinculado a esta factura.'],
  'Payment is already linked to another invoice': ['Le paiement est déjà lié à une autre facture.', 'الدفع مرتبط مسبقا بفاتورة أخرى.', 'El pago ya está vinculado a otra factura.'],
  'Payment is not linked to this invoice': ['Le paiement n’est pas lié à cette facture.', 'الدفع غير مرتبط بهذه الفاتورة.', 'El pago no está vinculado a esta factura.'],
  'Only draft quotes can be edited': ['Seuls les devis brouillon peuvent être modifiés.', 'يمكن تعديل مسودات عروض السعر فقط.', 'Solo pueden editarse presupuestos en borrador.'],
  'Only accepted quotes can be converted to an invoice': ['Seuls les devis acceptés peuvent devenir une facture.', 'يمكن تحويل عروض السعر المقبولة فقط إلى فاتورة.', 'Solo los presupuestos aceptados pueden convertirse en factura.'],
  'This booking cannot be rated yet': ['Cette réservation ne peut pas encore être notée.', 'لا يمكن تقييم هذا الحجز بعد.', 'Esta reserva aún no puede valorarse.'],
  'This booking has already been rated': ['Cette réservation a déjà été notée.', 'تم تقييم هذا الحجز مسبقا.', 'Esta reserva ya fue valorada.'],
  'This booking cannot be rated': ['Cette réservation ne peut pas être notée.', 'لا يمكن تقييم هذا الحجز.', 'Esta reserva no puede valorarse.'],
  'Stars must be an integer from 1 to 5': ['La note doit être un entier de 1 à 5.', 'يجب أن يكون التقييم عددا من 1 إلى 5.', 'La valoración debe ser un entero de 1 a 5.'],
  'Reference and email are required': ['Référence et e-mail requis.', 'المرجع والبريد مطلوبان.', 'Referencia y correo requeridos.'],
  'A reason is required for a debit entry': ['Un motif est requis pour un débit.', 'السبب مطلوب للخصم.', 'Se requiere un motivo para un débito.'],
  'Idempotency key is already used for another payment': ['Clé d’idempotence déjà utilisée pour un autre paiement.', 'مفتاح الدفع مستخدم مسبقا لدفع آخر.', 'Clave de idempotencia ya usada para otro pago.'],
  'An idempotency key (8-200 characters) is required for manual payments': ['Une clé d’idempotence (8 à 200 caractères) est requise pour les paiements manuels.', 'يلزم مفتاح دفع (8 إلى 200 حرف) للدفعات اليدوية.', 'Se requiere una clave de idempotencia (8 a 200 caracteres) para pagos manuales.'],
  'WhatsApp payment is not enabled for this agency': ['Le paiement WhatsApp n’est pas activé pour cette agence.', 'دفع واتساب غير مفعل لهذه الوكالة.', 'El pago por WhatsApp no está activado para esta agencia.'],
  'A cancelled or void booking cannot receive a WhatsApp payment declaration': ['Une réservation annulée ou nulle ne peut pas recevoir de déclaration WhatsApp.', 'لا يمكن لحجز ملغي أو باطل استقبال تصريح واتساب.', 'Una reserva cancelada o anulada no puede recibir declaración de WhatsApp.'],
  'Only an agency Owner, Manager or counter agent can confirm a reservation': ['Seul le propriétaire, le manager ou un agent de comptoir peut confirmer une réservation.', 'يمكن للمالك أو المدير أو موظف المكتب فقط تأكيد الحجز.', 'Solo el propietario, gerente o agente de mostrador puede confirmar una reserva.'],
  'Only an agency Owner or Manager can move the payment deadline': ['Seul le propriétaire ou le manager peut déplacer la date limite de paiement.', 'يمكن للمالك أو المدير فقط تغيير الموعد النهائي للدفع.', 'Solo el propietario o gerente puede mover la fecha límite de pago.'],
  'A cancelled or void booking cannot be confirmed': ['Une réservation annulée ou nulle ne peut pas être confirmée.', 'لا يمكن تأكيد حجز ملغي أو باطل.', 'Una reserva cancelada o anulada no puede confirmarse.'],
  'The scheduled pickup time has not passed yet.': ['L’heure de prise en charge prévue n’est pas encore passée.', 'لم يمر وقت الاستلام المقرر بعد.', 'La hora de recogida prevista aún no ha pasado.'],
  'Vehicle and locations must belong to the booking agency': ['Le véhicule et les lieux doivent appartenir à l’agence de la réservation.', 'يجب أن تنتمي السيارة والمواقع لوكالة الحجز.', 'El vehículo y las ubicaciones deben pertenecer a la agencia de la reserva.'],
  'Booking price cannot be negative': ['Le prix de la réservation ne peut pas être négatif.', 'لا يمكن أن يكون سعر الحجز سالبا.', 'El precio de la reserva no puede ser negativo.'],
  'Settlement amount must be greater than zero': ['Le montant du règlement doit être supérieur à zéro.', 'يجب أن يكون مبلغ التسوية أكبر من صفر.', 'El importe de liquidación debe ser mayor que cero.'],
  'Approval amount exceeds the subject amount': ['Le montant d’approbation dépasse le montant concerné.', 'مبلغ الموافقة يتجاوز المبلغ المعني.', 'El importe de aprobación supera el importe del objeto.'],
  'A pending approval already exists for this subject': ['Une approbation en attente existe déjà pour cet objet.', 'توجد موافقة معلقة مسبقا لهذا الموضوع.', 'Ya existe una aprobación pendiente para este objeto.'],
  'The requester cannot decide their own approval request': ['Le demandeur ne peut pas décider de sa propre demande.', 'لا يمكن لمقدم الطلب البت في طلبه.', 'El solicitante no puede decidir su propia solicitud.'],
  'The requester cannot decide their own contract charge': ['Le demandeur ne peut pas décider de ses propres frais.', 'لا يمكن لمقدم الطلب البت في رسومه.', 'El solicitante no puede decidir su propio cargo.'],
  'This booking is already signed online.': ['Cette réservation est déjà signée en ligne.', 'تم توقيع هذا الحجز عبر الإنترنت مسبقا.', 'Esta reserva ya está firmada en línea.'],
  'Delivery already sent': ['Envoi déjà effectué.', 'تم الإرسال مسبقا.', 'Envío ya realizado.'],
  'Unknown channel': ['Canal inconnu.', 'قناة غير معروفة.', 'Canal desconocido.'],
  'Delivery failed': ['Échec de l’envoi.', 'فشل الإرسال.', 'Error de envío.'],
  'Schedule already completed': ['Planning déjà terminé.', 'الجدول مكتمل مسبقا.', 'Programa ya completado.'],
  'A category with this name already exists': ['Une catégorie avec ce nom existe déjà.', 'توجد فئة بهذا الاسم مسبقا.', 'Ya existe una categoría con este nombre.'],
  'An active schedule already exists for this vehicle with the same type and category': ['Un planning actif existe déjà pour ce véhicule, même type et catégorie.', 'يوجد جدول نشط مسبقا لهذه السيارة بنفس النوع والفئة.', 'Ya existe un programa activo para este vehículo con el mismo tipo y categoría.'],
  'Booking unavailable. Payment refund requires support review.': ['Réservation indisponible. Remboursement à vérifier par le support.', 'الحجز غير متاح. يلزم تدخل الدعم للاسترداد.', 'Reserva no disponible. Reembolso pendiente de revisión de soporte.'],
  'Booking expired. Payment refund requires support review.': ['Réservation expirée. Remboursement à vérifier par le support.', 'انتهى الحجز. يلزم تدخل الدعم للاسترداد.', 'Reserva caducada. Reembolso pendiente de revisión de soporte.'],
  'Booking finalisation failed. Payment refund requires support review.': ['Finalisation échouée. Remboursement à vérifier par le support.', 'فشل إتمام الحجز. يلزم تدخل الدعم للاسترداد.', 'Finalización fallida. Reembolso pendiente de revisión de soporte.'],
  'Booking payment failed. Payment refund requires support review.': ['Paiement échoué. Remboursement à vérifier par le support.', 'فشل الدفع. يلزم تدخل الدعم للاسترداد.', 'Pago fallido. Reembolso pendiente de revisión de soporte.'],
  'Payment was partially refunded; the remaining balance refund requires support review.': ['Paiement partiellement remboursé ; le solde nécessite le support.', 'تم استرداد الدفع جزئيا؛ الباقي يحتاج الدعم.', 'Pago parcialmente reembolsado; el resto requiere soporte.'],
  'Company name is required for company clients (companyName)': ['Nom de société requis pour les clients entreprise.', 'اسم الشركة مطلوب لزبناء الشركات.', 'Nombre de empresa requerido para clientes empresa.'],
  'View name is required': ['Nom de vue requis.', 'اسم العرض مطلوب.', 'Nombre de vista requerido.'],
  'Category not found for this schedule': ['Catégorie introuvable pour ce planning.', 'الفئة غير موجودة لهذا الجدول.', 'Categoría no encontrada para este programa.'],
  'Work order not found for this expense': ['Ordre de travail introuvable pour cette dépense.', 'أمر العمل غير موجود لهذا المصروف.', 'Orden de trabajo no encontrada para este gasto.'],
  'Category not found for this expense': ['Catégorie introuvable pour cette dépense.', 'الفئة غير موجودة لهذا المصروف.', 'Categoría no encontrada para este gasto.'],
  'Invalid country: the country does not belong to the location agency': ['Pays invalide : il n’appartient pas à l’agence du lieu.', 'بلد غير صالح: لا ينتمي لوكالة الموقع.', 'País no válido: no pertenece a la agencia de la ubicación.'],
  'This idempotency key was already used for a different cash movement.': ['Clé déjà utilisée pour un autre mouvement de caisse.', 'المفتاح مستخدم مسبقا لحركة صندوق أخرى.', 'Clave ya usada para otro movimiento de caja.'],
  'Reserved cannot be assigned by staff; confirm the reservation or record a payment instead': ['Le statut Réservé ne peut pas être assigné par le personnel ; confirmez ou enregistrez un paiement.', 'لا يمكن للموظفين تعيين حالة محجوز؛ أكد الحجز أو سجل دفعا.', 'El personal no puede asignar Reservado; confirma la reserva o registra un pago.'],
  'Payment statuses can only be changed through a verified payment workflow': ['Les statuts de paiement ne changent que via un flux de paiement vérifié.', 'حالات الدفع تتغير فقط عبر مسار دفع موثق.', 'Los estados de pago solo cambian mediante un flujo verificado.'],
  'A partial refund requires an amount greater than 0.': ['Un remboursement partiel exige un montant supérieur à 0.', 'الاسترداد الجزئي يتطلب مبلغا أكبر من 0.', 'Un reembolso parcial requiere un importe mayor que 0.'],
  'Invalid payment deadline: expected a future date no later than pickup': ['Échéance de paiement invalide : date future au plus tard à la prise en charge.', 'أجل الدفع غير صالح: تاريخ مستقبلي قبل الاستلام.', 'Plazo de pago no válido: fecha futura no posterior a la recogida.'],
  'Payment deadline override limit reached for this booking': ['Limite de report d’échéance atteinte pour cette réservation.', 'تم بلوغ حد تأجيل أجل الدفع لهذا الحجز.', 'Límite de aplazamiento alcanzado para esta reserva.'],
  'Staff accounts must be created through agency membership management': ['Les comptes employés se créent via la gestion des membres d’agence.', 'حسابات الموظفين تنشأ عبر إدارة أعضاء الوكالة.', 'Las cuentas de empleado se crean desde la gestión de miembros.'],
  'Staff accounts must be managed through agency membership management': ['Les comptes employés se gèrent via la gestion des membres d’agence.', 'حسابات الموظفين تدار عبر إدارة أعضاء الوكالة.', 'Las cuentas de empleado se gestionan desde la gestión de miembros.'],
  'You cannot delete your own account.': ['Vous ne pouvez pas supprimer votre propre compte.', 'لا يمكنك حذف حسابك.', 'No puedes eliminar tu propia cuenta.'],
  'One or more users were not found.': ['Un ou plusieurs utilisateurs introuvables.', 'مستخدم أو أكثر غير موجود.', 'Uno o más usuarios no encontrados.'],
  'One or more bookings were not found.': ['Une ou plusieurs réservations introuvables.', 'حجز أو أكثر غير موجود.', 'Una o más reservas no encontradas.'],
  'A cancelled, void, completed, unpaid or unconfirmed booking cannot be signed online.': ['Une réservation annulée, nulle, terminée, impayée ou non confirmée ne peut pas être signée en ligne.', 'لا يمكن توقيع حجز ملغي أو باطل أو منته أو غير مدفوع أو غير مؤكد عبر الإنترنت.', 'Una reserva cancelada, anulada, completada, impagada o no confirmada no puede firmarse en línea.'],
  'Booking has no payable checkout amount': ['Aucun montant payable pour cette réservation.', 'لا يوجد مبلغ قابل للدفع لهذا الحجز.', 'La reserva no tiene importe pagable.'],
  'Payment currency mismatch': ['Devise de paiement différente.', 'عملة الدفع مختلفة.', 'Moneda de pago distinta.'],
  'Payment amount mismatch': ['Montant de paiement différent.', 'مبلغ الدفع مختلف.', 'Importe de pago distinto.'],
  'Odometer reading is required for this schedule': ['Relevé kilométrique requis pour ce planning.', 'قراءة العداد مطلوبة لهذا الجدول.', 'Lectura del odómetro requerida para este programa.'],
  // R16 i18n: overlap 409 + import report/file messages.
  'The car is no longer available for the selected rental dates': ['Le véhicule n’est plus disponible aux dates sélectionnées : une autre réservation ou un blocage occupe ces dates. Choisissez d’autres dates ou un autre véhicule.', 'السيارة لم تعد متاحة في التواريخ المختارة: حجز آخر أو حظر يشغل هذه التواريخ. اختر تواريخ أخرى أو سيارة أخرى.', 'El vehículo ya no está disponible en las fechas seleccionadas: otra reserva o un bloqueo ocupa esas fechas. Elige otras fechas u otro vehículo.'],
  'Car unavailable for these dates: conflicts with an existing booking': ['Véhicule indisponible à ces dates : conflit avec une réservation existante.', 'السيارة غير متاحة في هذه التواريخ: تعارض مع حجز موجود.', 'Vehículo no disponible en estas fechas: conflicto con una reserva existente.'],
  'Car unavailable for these dates: maintenance block': ['Véhicule indisponible à ces dates : blocage maintenance.', 'السيارة غير متاحة في هذه التواريخ: حظر صيانة.', 'Vehículo no disponible en estas fechas: bloqueo de mantenimiento.'],
  'Invalid locations for supplier': ['Lieux invalides pour cette agence.', 'مواقع غير صالحة لهذه الوكالة.', 'Ubicaciones no válidas para esta agencia.'],
  'Company name is required for company clients': ['Nom de société requis pour les clients entreprise.', 'اسم الشركة مطلوب لعملاء الشركات.', 'Nombre de empresa requerido para clientes empresa.'],
  'Client is trashed and cannot be booked (CLIENT_TRASHED)': ['Client dans la corbeille : réservation impossible.', 'العميل في سلة المهملات: الحجز غير ممكن.', 'Cliente en la papelera: no se puede reservar.'],
  'Client is blocked and cannot be booked (CLIENT_BLOCKED)': ['Client bloqué : réservation impossible.', 'العميل محظور: الحجز غير ممكن.', 'Cliente bloqueado: no se puede reservar.'],
  'Possible duplicate: an expense with the same date, car (or general), category and amount already exists': ['Doublon possible : une dépense avec la même date, le même véhicule (ou générale), la même catégorie et le même montant existe déjà.', 'تكرار محتمل: توجد مصروفات بنفس التاريخ والسيارة (أو عامة) والفئة والمبلغ.', 'Posible duplicado: ya existe un gasto con la misma fecha, vehículo (o general), categoría e importe.'],
  'Unknown import entity': ['Type d’import inconnu.', 'نوع استيراد غير معروف.', 'Tipo de importación desconocido.'],
  'Template could not be generated': ['Le modèle n’a pas pu être généré.', 'تعذّر إنشاء القالب.', 'No se pudo generar la plantilla.'],
  'No file uploaded (expected a multipart field named "file")': ['Aucun fichier envoyé (champ « file » attendu).', 'لم يُرفع أي ملف (الحقل file متوقع).', 'No se subió ningún archivo (se esperaba el campo file).'],
  'Only .xlsx files are accepted': ['Seuls les fichiers .xlsx sont acceptés.', 'تُقبل ملفات .xlsx فقط.', 'Solo se aceptan archivos .xlsx.'],
  'Import failed': ['Échec de l’import.', 'فشل الاستيراد.', 'Error de importación.'],
  'The uploaded file is not a valid .xlsx workbook': ['Le fichier envoyé n’est pas un classeur .xlsx valide.', 'الملف المرفوع ليس مصنف .xlsx صالحاً.', 'El archivo subido no es un libro .xlsx válido.'],
  'The workbook has no worksheet': ['Le classeur ne contient aucune feuille.', 'لا يحتوي المصنف على أي ورقة.', 'El libro no tiene hojas.'],
}

const VERBS: Record<string, Triple> = {
  amend: ['modifier', 'تعديل', 'modificar'],
  assign: ['assigner', 'تعيين', 'asignar'],
  cancel: ['annuler', 'إلغاء', 'cancelar'],
  change: ['changer', 'تغيير', 'cambiar'],
  check: ['vérifier', 'التحقق من', 'comprobar'],
  create: ['créer', 'إنشاء', 'crear'],
  delete: ['supprimer', 'حذف', 'eliminar'],
  get: ['consulter', 'عرض', 'consultar'],
  manage: ['gérer', 'إدارة', 'gestionar'],
  read: ['consulter', 'عرض', 'consultar'],
  resend: ['renvoyer', 'إعادة إرسال', 'reenviar'],
  restore: ['restaurer', 'استعادة', 'restaurar'],
  search: ['rechercher', 'البحث', 'buscar'],
  trash: ['mettre à la corbeille', 'نقل إلى المهملات', 'mover a la papelera'],
  update: ['modifier', 'تعديل', 'modificar'],
}

const OBJECTS: Record<string, Triple> = {
  'booking information': ['les informations de réservation', 'معلومات الحجز', 'la información de la reserva'],
  bookings: ['les réservations', 'الحجوزات', 'las reservas'],
  'some of the bookings': ['certaines réservations', 'بعض الحجوزات', 'algunas reservas'],
  'this booking': ['cette réservation', 'هذا الحجز', 'esta reserva'],
  'this car': ['ce véhicule', 'هذه السيارة', 'este vehículo'],
  'this car gallery': ['la galerie de ce véhicule', 'معرض هذه السيارة', 'la galería de este vehículo'],
  'this car image': ['l’image de ce véhicule', 'صورة هذه السيارة', 'la imagen de este vehículo'],
  clients: ['les clients', 'الزبناء', 'los clientes'],
  'some of the clients': ['certains clients', 'بعض الزبناء', 'algunos clientes'],
  'this client': ['ce client', 'هذا الزبون', 'este cliente'],
  'this country': ['ce pays', 'هذا البلد', 'este país'],
  'this location': ['ce lieu', 'هذا الموقع', 'esta ubicación'],
  'this location image': ['l’image de ce lieu', 'صورة هذا الموقع', 'la imagen de esta ubicación'],
  supplier: ['l’agence', 'الوكالة', 'la agencia'],
  'supplier information': ['les informations de l’agence', 'معلومات الوكالة', 'la información de la agencia'],
  'this supplier': ['cette agence', 'هذه الوكالة', 'esta agencia'],
  'this supplier contract': ['le contrat de cette agence', 'عقد هذه الوكالة', 'el contrato de esta agencia'],
  'this supplier stamp': ['le tampon de cette agence', 'ختم هذه الوكالة', 'el sello de esta agencia'],
  user: ['l’utilisateur', 'المستخدم', 'el usuario'],
  'user information': ['les informations utilisateur', 'معلومات المستخدم', 'la información del usuario'],
  'another user': ['un autre utilisateur', 'مستخدم آخر', 'otro usuario'],
  'some of the users': ['certains utilisateurs', 'بعض المستخدمين', 'algunos usuarios'],
  'users to another supplier': ['des utilisateurs à une autre agence', 'مستخدمين لوكالة أخرى', 'usuarios a otra agencia'],
  'this avatar': ['cet avatar', 'هذه الصورة', 'este avatar'],
  'this license': ['ce permis', 'هذه الرخصة', 'esta licencia'],
  'user password': ['le mot de passe utilisateur', 'كلمة مرور المستخدم', 'la contraseña del usuario'],
  'this password': ['ce mot de passe', 'كلمة المرور هذه', 'esta contraseña'],
  'this password state': ['l’état de ce mot de passe', 'حالة كلمة المرور', 'el estado de esta contraseña'],
  'these tokens': ['ces jetons', 'هذه الرموز', 'estos tokens'],
  'this push token': ['ce jeton push', 'رمز الإشعارات هذا', 'este token push'],
  'this link': ['ce lien', 'هذا الرابط', 'este enlace'],
  'this user notification setting': ['ce réglage de notification', 'إعداد الإشعارات هذا', 'este ajuste de notificación'],
  'signing links for this booking': ['les liens de signature de cette réservation', 'روابط توقيع هذا الحجز', 'los enlaces de firma de esta reserva'],
  'booking status': ['le statut de la réservation', 'حالة الحجز', 'el estado de la reserva'],
}

const pick = (triple: Triple, lang: Lang): string => triple[LANG_INDEX[lang]]

const invalidNoun = (noun: string, lang: Lang): string | undefined => {
  const entry = NOUNS[noun] || NOUNS[noun.toLowerCase()]
  if (!entry) {
return undefined
}
  const label = pick(entry, lang)
  if (lang === 'fr') {
return `Valeur invalide : ${label}.`
}
  if (lang === 'ar') {
return `قيمة غير صالحة: ${label}.`
}
  return `Valor no válido: ${label}.`
}

const notFoundNoun = (noun: string, lang: Lang): string | undefined => {
  const entry = NOUNS[noun] || NOUNS[noun.toLowerCase()]
  if (!entry) {
return undefined
}
  const label = pick(entry, lang)
  if (lang === 'fr') {
return `Introuvable : ${label}.`
}
  if (lang === 'ar') {
return `غير موجود: ${label}.`
}
  return `No encontrado: ${label}.`
}

const requiredNoun = (noun: string, lang: Lang): string | undefined => {
  const entry = NOUNS[noun] || NOUNS[noun.toLowerCase()]
  if (!entry) {
return undefined
}
  const label = pick(entry, lang)
  if (lang === 'fr') {
return `Champ requis : ${label}.`
}
  if (lang === 'ar') {
return `حقل مطلوب: ${label}.`
}
  return `Campo requerido: ${label}.`
}

// Templated messages: keep the interpolated value (plate, amount,
// count...) — it is data, not English prose.
const TEMPLATES: Array<[RegExp, Triple]> = [
  // R16 i18n: overlap/maintenance/document conflicts + import rows.
  // Field names stay raw: they are the spreadsheet column headers the
  // operator must find in the file.
  [/^The car has an overdue maintenance schedule \((.+)\) and cannot be booked until it is serviced$/, ['Maintenance en retard ($1) : le véhicule ne peut pas être réservé avant l’entretien.', 'صيانة متأخرة ($1): لا يمكن حجز السيارة قبل الصيانة.', 'Mantenimiento vencido ($1): el vehículo no puede reservarse hasta el servicio.']],
  [/^The car has a maintenance schedule due during the rental \((.+)\) and cannot be booked until it is serviced$/, ['Maintenance due pendant la location ($1) : le véhicule ne peut pas être réservé avant l’entretien.', 'صيانة مستحقة أثناء الإيجار ($1): لا يمكن حجز السيارة قبل الصيانة.', 'Mantenimiento debido durante el alquiler ($1): el vehículo no puede reservarse hasta el servicio.']],
  [/^The car has an expired document \((.+)\) and cannot be booked until it is renewed$/, ['Document expiré ($1) : le véhicule ne peut pas être réservé avant renouvellement.', 'وثيقة منتهية ($1): لا يمكن حجز السيارة قبل التجديد.', 'Documento caducado ($1): el vehículo no puede reservarse hasta renovarlo.']],
  // R19 (gap-hunt #4): plain double-book 409 names the conflicting
  // booking reference + window, localized like EXTENSION_CONFLICT.
  [/^The car is no longer available for the selected rental dates - reserved by booking (\S+) from (\S+) to (\S+)\. Choose other dates or another car\.$/, ['Le véhicule n’est plus disponible aux dates sélectionnées : réservé par la réservation $1 du $2 au $3. Choisissez d’autres dates ou un autre véhicule.', 'السيارة لم تعد متاحة في التواريخ المختارة: محجوزة بواسطة الحجز $1 من $2 إلى $3. اختر تواريخ أخرى أو سيارة أخرى.', 'El vehículo ya no está disponible en las fechas seleccionadas: reservado por la reserva $1 del $2 al $3. Elige otras fechas u otro vehículo.']],
  [/^Booking (\S+) conflicts with booking (\S+) from (\S+) to (\S+) for the selected dates\.$/, ['La réservation $1 est en conflit avec la réservation $2 du $3 au $4 pour les dates sélectionnées.', 'الحجز $1 يتعارض مع الحجز $2 من $3 إلى $4 في التواريخ المختارة.', 'La reserva $1 entra en conflicto con la reserva $2 del $3 al $4 en las fechas seleccionadas.']],
  [/^(?:EXTENSION_CONFLICT: )?.*reserved by booking (\S+) from (\S+)\. Latest free return: (\S+)\.$/, ['Prolongation impossible : véhicule réservé par $1 à partir du $2. Retour libre au plus tard : $3.', 'التمديد غير ممكن: السيارة محجوزة بواسطة $1 ابتداءً من $2. آخر إرجاع حر: $3.', 'Prolongación no posible: vehículo reservado por $1 desde $2. Devolución libre más tardía: $3.']],
  [/^Missing required field: (.+)$/, ['Champ requis manquant : $1.', 'حقل مطلوب مفقود: $1.', 'Falta el campo requerido: $1.']],
  [/^Missing required column: (.+) \(columns found: (.+)\)$/, ['Colonne requise manquante : $1 (colonnes trouvées : $2).', 'عمود مطلوب مفقود: $1 (الأعمدة الموجودة: $2).', 'Falta la columna requerida: $1 (columnas encontradas: $2).']],
  [/^File exceeds the maximum of (\d+) data rows(?: \(found (\d+)\))?; nothing was processed$/, ['Fichier trop grand : maximum $1 lignes de données. Rien n’a été traité.', 'الملف كبير جداً: الحد الأقصى $1 صف بيانات. لم يُعالج شيء.', 'Archivo demasiado grande: máximo $1 filas de datos. No se procesó nada.']],
  [/^Invalid (.+?): "([^"]*)" \(allowed: (.+)\)$/, ['Valeur invalide pour $1 : « $2 » (valeurs permises : $3).', 'قيمة غير صالحة لـ $1: «$2» (القيم المسموحة: $3).', 'Valor no válido para $1: «$2» (valores permitidos: $3).']],
  [/^Invalid date for (.+?): "([^"]*)" \(expected YYYY-MM-DD\)$/, ['Date invalide pour $1 : « $2 » (format attendu AAAA-MM-JJ).', 'تاريخ غير صالح لـ $1: «$2» (الصيغة المتوقعة YYYY-MM-DD).', 'Fecha no válida para $1: «$2» (formato esperado AAAA-MM-DD).']],
  [/^Invalid date: "([^"]*)" \(expected YYYY-MM-DD\)$/, ['Date invalide : « $1 » (format attendu AAAA-MM-JJ).', 'تاريخ غير صالح: «$1» (الصيغة المتوقعة YYYY-MM-DD).', 'Fecha no válida: «$1» (formato esperado AAAA-MM-DD).']],
  [/^Invalid date for (.+?): "([^"]*)"$/, ['Date invalide pour $1 : « $2 ».', 'تاريخ غير صالح لـ $1: «$2».', 'Fecha no válida para $1: «$2».']],
  [/^Invalid (.+?): "([^"]*)" \(must be > 0 and within the maximum amount\)$/, ['Montant invalide pour $1 : « $2 » (doit être > 0 et sous le maximum).', 'مبلغ غير صالح لـ $1: «$2» (يجب أن يكون > 0 ودون الحد الأقصى).', 'Importe no válido para $1: «$2» (debe ser > 0 y estar bajo el máximo).']],
  [/^Invalid (.+?): "([^"]*)" \(must be >= 0\)$/, ['Valeur invalide pour $1 : « $2 » (doit être >= 0).', 'قيمة غير صالحة لـ $1: «$2» (يجب أن تكون >= 0).', 'Valor no válido para $1: «$2» (debe ser >= 0).']],
  [/^Invalid (.+?): "([^"]*)" \(expected true\/false\)$/, ['Valeur invalide pour $1 : « $2 » (true/false attendu).', 'قيمة غير صالحة لـ $1: «$2» (المتوقع true/false).', 'Valor no válido para $1: «$2» (se esperaba true/false).']],
  [/^Invalid phone: "([^"]*)" \(.+\)$/, ['Téléphone invalide : « $1 » (9 à 15 chiffres, ex. 0612345678 ou +212612345678).', 'هاتف غير صالح: «$1» (9 إلى 15 رقماً، مثال 0612345678 أو +212612345678).', 'Teléfono no válido: «$1» (9 a 15 dígitos, ej. 0612345678 o +212612345678).']],
  [/^Invalid status for import: "([^"]*)" \(.+\)$/, ['Statut invalide pour l’import : « $1 » (permis : reserved, pending — les statuts de paiement ne s’importent pas).', 'حالة غير صالحة للاستيراد: «$1» (المسموح: reserved, pending — حالات الدفع لا تُستورد).', 'Estado no válido para importar: «$1» (permitidos: reserved, pending — los estados de pago no se importan).']],
  [/^Invalid (.+?): exceeds (\d+) characters$/, ['Valeur trop longue pour $1 : maximum $2 caractères.', 'قيمة طويلة جداً لـ $1: الحد الأقصى $2 حرفاً.', 'Valor demasiado largo para $1: máximo $2 caracteres.']],
  [/^Invalid minimumAge: (.+) \(must be between 18 and 99\)$/, ['Âge minimum invalide : $1 (entre 18 et 99).', 'العمر الأدنى غير صالح: $1 (بين 18 و99).', 'Edad mínima no válida: $1 (entre 18 y 99).']],
  [/^Invalid year: (.+) \(must be between 1900 and (\d+)\)$/, ['Année invalide : $1 (entre 1900 et $2).', 'سنة غير صالحة: $1 (بين 1900 و$2).', 'Año no válido: $1 (entre 1900 y $2).']],
  [/^Invalid (.+?): "([^"]*)"$/, ['Valeur invalide pour $1 : « $2 ».', 'قيمة غير صالحة لـ $1: «$2».', 'Valor no válido para $1: «$2».']],
  [/^Invalid (.+)$/, ['Valeur invalide : $1.', 'قيمة غير صالحة: $1.', 'Valor no válido: $1.']],
  [/^Unknown location for this agency: "([^"]*)"$/, ['Lieu inconnu pour cette agence : « $1 ».', 'موقع غير معروف لهذه الوكالة: «$1».', 'Ubicación desconocida para esta agencia: «$1».']],
  [/^Ambiguous location name for this agency: "([^"]*)"$/, ['Nom de lieu ambigu pour cette agence : « $1 ».', 'اسم موقع غامض لهذه الوكالة: «$1».', 'Nombre de ubicación ambiguo para esta agencia: «$1».']],
  [/^Plate already exists for this agency: "([^"]*)"$/, ['Immatriculation déjà existante pour cette agence : « $1 ».', 'لوحة موجودة مسبقاً لهذه الوكالة: «$1».', 'Matrícula ya existente para esta agencia: «$1».']],
  [/^Duplicate plate in file: "([^"]*)" \(first seen at row (\d+)\)$/, ['Immatriculation en double dans le fichier : « $1 » (première fois ligne $2).', 'لوحة مكررة في الملف: «$1» (أول مرة في الصف $2).', 'Matrícula duplicada en el archivo: «$1» (primera vez en la fila $2).']],
  [/^Client email already exists for this agency: "([^"]*)"$/, ['E-mail client déjà existant pour cette agence : « $1 ».', 'بريد العميل موجود مسبقاً لهذه الوكالة: «$1».', 'Correo del cliente ya existente para esta agencia: «$1».']],
  [/^Email is already registered: "([^"]*)"$/, ['E-mail déjà enregistré : « $1 ».', 'البريد مسجل مسبقاً: «$1».', 'Correo ya registrado: «$1».']],
  [/^Duplicate email in file: "([^"]*)" \(first seen at row (\d+)\)$/, ['E-mail en double dans le fichier : « $1 » (première fois ligne $2).', 'بريد مكرر في الملف: «$1» (أول مرة في الصف $2).', 'Correo duplicado en el archivo: «$1» (primera vez en la fila $2).']],
  [/^CIN already exists for this agency: "([^"]*)"$/, ['CIN déjà existante pour cette agence : « $1 ».', 'بطاقة الهوية موجودة مسبقاً لهذه الوكالة: «$1».', 'CIN ya existente para esta agencia: «$1».']],
  [/^Duplicate CIN in file: "([^"]*)" \(first seen at row (\d+)\)$/, ['CIN en double dans le fichier : « $1 » (première fois ligne $2).', 'بطاقة هوية مكررة في الملف: «$1» (أول مرة في الصف $2).', 'CIN duplicada en el archivo: «$1» (primera vez en la fila $2).']],
  [/^Unknown car plate for this agency: "([^"]*)"$/, ['Immatriculation inconnue pour cette agence : « $1 ».', 'لوحة سيارة غير معروفة لهذه الوكالة: «$1».', 'Matrícula desconocida para esta agencia: «$1».']],
  [/^Unknown client email for this agency: "([^"]*)"$/, ['E-mail client inconnu pour cette agence : « $1 ».', 'بريد عميل غير معروف لهذه الوكالة: «$1».', 'Correo de cliente desconocido para esta agencia: «$1».']],
  [/^Car unavailable for these dates: conflicts with row (\d+) of this file$/, ['Véhicule indisponible à ces dates : conflit avec la ligne $1 de ce fichier.', 'السيارة غير متاحة في هذه التواريخ: تعارض مع الصف $1 من هذا الملف.', 'Vehículo no disponible en estas fechas: conflicto con la fila $1 de este archivo.']],
  [/^Car "([^"]*)" has no location; a booking cannot be created$/, ['Le véhicule « $1 » n’a aucun lieu : réservation impossible.', 'السيارة «$1» ليس لها موقع: الحجز غير ممكن.', 'El vehículo «$1» no tiene ubicación: no se puede crear la reserva.']],
  [/^Invalid rental dates: "to" must be after "from"$/, ['Dates invalides : « to » doit être après « from ».', 'تواريخ غير صالحة: يجب أن يكون to بعد from.', 'Fechas no válidas: to debe ser después de from.']],
  [/^paidAmount \((.+)\) exceeds amount \((.+)\)$/, ['paidAmount ($1) dépasse amount ($2).', 'paidAmount ($1) يتجاوز amount ($2).', 'paidAmount ($1) supera amount ($2).']],
  [/^Vendor is too long \(max (\d+) characters\)$/, ['Fournisseur trop long (maximum $1 caractères).', 'المورّد طويل جداً (الحد الأقصى $1 حرفاً).', 'Proveedor demasiado largo (máximo $1 caracteres).']],
  [/^Note is too long \(max (\d+) characters\)$/, ['Note trop longue (maximum $1 caractères).', 'الملاحظة طويلة جداً (الحد الأقصى $1 حرفاً).', 'Nota demasiado larga (máximo $1 caracteres).']],
  [/^(Client|Expense|Booking|Car) could not be created(?:: (.+)| \(status (\d+)\))?$/, ['Création impossible ($1) : vérifiez la ligne puis réessayez.', 'تعذّر الإنشاء ($1): تحقق من الصف ثم أعد المحاولة.', 'No se pudo crear ($1): revisa la fila e inténtalo de nuevo.']],
  [/^Import rolled back after a failure at row (\d+): (\d+) created row\(s\) removed - nothing from this file was kept$/, ['Import annulé après un échec ligne $1 : $2 ligne(s) créée(s) supprimée(s) — rien de ce fichier n’a été gardé.', 'أُلغي الاستيراد بعد فشل في الصف $1: حُذف $2 صف منشأ — لم يُحتفظ بشيء من هذا الملف.', 'Importación revertida tras un fallo en la fila $1: $2 fila(s) creada(s) eliminada(s) — no se guardó nada de este archivo.']],
  [/^Rollback incomplete: (.+)$/, ['Annulation incomplète : $1.', 'الإلغاء غير مكتمل: $1.', 'Reversión incompleta: $1.']],
  [/^Another live car of this agency already uses license plate (.+)\.$/, ['Un autre véhicule actif de cette agence utilise déjà l’immatriculation $1.', 'سيارة نشطة أخرى في هذه الوكالة تستخدم لوحة الترقيم $1 مسبقا.', 'Otro vehículo activo de esta agencia ya usa la matrícula $1.']],
  [/^Maximum (\d+) gallery images$/, ['Maximum $1 images de galerie.', 'الحد الأقصى $1 صورة في المعرض.', 'Máximo $1 imágenes de galería.']],
  [/reason of 3 to 1000 characters/, ['Un motif de 3 à 1000 caractères est requis.', 'يلزم سبب من 3 إلى 1000 حرف.', 'Se requiere un motivo de 3 a 1000 caracteres.']],
  [/at most 1000 characters/, ['1000 caractères maximum.', '1000 حرف كحد أقصى.', 'Máximo 1000 caracteres.']],
  [/already exists for this agency$/, ['Cette identité client existe déjà pour cette agence.', 'هوية الزبون هذه موجودة مسبقا لهذه الوكالة.', 'Esta identidad de cliente ya existe para esta agencia.']],
  [/is seed data and cannot be deleted\.?$/, ['Données de démonstration protégées : suppression impossible.', 'بيانات تجريبية محمية: لا يمكن الحذف.', 'Datos de demostración protegidos: no se puede eliminar.']],
  [/is already trashed\.$/, ['Déjà dans la corbeille.', 'في المهملات مسبقا.', 'Ya está en la papelera.']],
  [/is not trashed\./, ['N’est pas dans la corbeille. Mettez-le d’abord à la corbeille.', 'ليس في المهملات. انقله إلى المهملات أولا.', 'No está en la papelera. Muévelo primero a la papelera.']],
  [/is already cancelled\.$/, ['Cette réservation est déjà annulée.', 'هذا الحجز ملغي مسبقا.', 'Esta reserva ya está cancelada.']],
  [/conflicts with booking .+ for the selected dates\.$/, ['Conflit avec une autre réservation aux dates sélectionnées.', 'تعارض مع حجز آخر في التواريخ المختارة.', 'Conflicto con otra reserva en las fechas seleccionadas.']],
  [/conflicts with scheduled maintenance/, ['Conflit avec une maintenance programmée aux dates sélectionnées.', 'تعارض مع صيانة مجدولة في التواريخ المختارة.', 'Conflicto con un mantenimiento programado en las fechas seleccionadas.']],
  [/^Only .+ can be (edited|deleted|confirmed|issued|converted)/, ['Action impossible dans l’état actuel.', 'الإجراء غير ممكن في الحالة الحالية.', 'Acción no posible en el estado actual.']],
  [/approval is pending$/, ['Approbation en attente.', 'الموافقة معلقة.', 'Aprobación pendiente.']],
  [/approval was rejected$/, ['Approbation rejetée.', 'تم رفض الموافقة.', 'Aprobación rechazada.']],
  [/needs an approval request first/, ['Une demande d’approbation est d’abord requise.', 'يلزم طلب موافقة أولا.', 'Primero se requiere una solicitud de aprobación.']],
  [/requires support review\.?$/, ['Vérification du support requise.', 'يلزم تدخل الدعم.', 'Se requiere revisión de soporte.']],
  [/Support review is required\.?$/, ['Vérification du support requise.', 'يلزم تدخل الدعم.', 'Se requiere revisión de soporte.']],
  [/support review is required\.?$/, ['Vérification du support requise.', 'يلزم تدخل الدعم.', 'Se requiere revisión de soporte.']],
  [/the payment was refunded/, ['Le paiement a été remboursé.', 'تم استرداد الدفع.', 'El pago fue reembolsado.']],
  [/^Unable to (download|upload|delete|create|update|remove|list) /, ['Opération impossible. Réessayez.', 'تعذرت العملية. حاول مجددا.', 'Operación no posible. Inténtalo de nuevo.']],
  [/must belong to the .+ agency$/, ['Doit appartenir à l’agence concernée.', 'يجب أن ينتمي إلى الوكالة المعنية.', 'Debe pertenecer a la agencia correspondiente.']],
  [/^A reason is required/, ['Un motif est requis.', 'السبب مطلوب.', 'Se requiere un motivo.']],
  [/^A reason of at least 3 characters is required$/, ['Un motif d’au moins 3 caractères est requis.', 'يلزم سبب من 3 أحرف على الأقل.', 'Se requiere un motivo de al menos 3 caracteres.']],
]


// Help+simplify 21 Dec 2026: coded refusals (CODE: English sentence)
// get a plain localized sentence by code, so an AR/FR operator never
// sees a raw English code at the moment he is blocked. Amounts/dates
// in the original sentence are dropped only where the code alone
// carries the action; the UI shows the money plan separately.
const CODED: Record<string, Triple> = {
  AMENDMENT_TERMINAL: ['Cette réservation est terminée ou annulée : elle ne peut plus être modifiée.', 'هذا الحجز منتهٍ أو ملغي: لا يمكن تعديله.', 'Esta reserva está completada o cancelada: ya no se puede modificar.'],
  AMENDMENT_FROM_AFTER_HANDOVER: ['La voiture est déjà sortie : la date de départ ne peut plus changer, seul le retour peut être repoussé.', 'السيارة خرجت بالفعل: تاريخ الانطلاق لا يتغير، والرجوع يمكن تأجيله فقط.', 'El coche ya salió: la fecha de inicio no puede cambiar, solo puede retrasarse la devolución.'],
  AMENDMENT_SHORTEN_ACTIVE: ['La voiture est sortie : le retour peut seulement être repoussé, pas avancé. Pour raccourcir, enregistrez le retour.', 'السيارة خرجت: الرجوع يمكن تأجيله فقط لا تقديمه. للتقصير سجّل الرجوع.', 'El coche está fuera: la devolución solo puede retrasarse, no adelantarse. Para acortar, registre la devolución.'],
  AMENDMENT_CORRECTION_AFTER_HANDOVER: ['Correction impossible après la remise des clés.', 'التصحيح غير ممكن بعد تسليم المفاتيح.', 'Corrección no posible tras la entrega de llaves.'],
  AMENDMENT_DATE_AFTER_RETURN: ['La voiture est déjà revenue : les dates ne peuvent plus changer.', 'السيارة رجعت بالفعل: التواريخ لا يمكن تغييرها.', 'El coche ya volvió: las fechas ya no pueden cambiar.'],
  AMENDMENT_PAST_FROM: ['La nouvelle date de départ ne peut pas être dans le passé.', 'تاريخ الانطلاق الجديد لا يمكن أن يكون في الماضي.', 'La nueva fecha de inicio no puede estar en el pasado.'],
  AMENDMENT_PAST_TO: ['La nouvelle date de retour ne peut pas être dans le passé.', 'تاريخ الرجوع الجديد لا يمكن أن يكون في الماضي.', 'La nueva fecha de devolución no puede estar en el pasado.'],
  AMENDMENT_NO_CHANGE: ['Rien n’a changé : modifiez une date puis appliquez.', 'لم يتغير شيء: غيّر تاريخاً ثم طبّق.', 'Nada cambió: cambie una fecha y aplique.'],
  AMENDMENT_ISSUED_INVOICE: ['Une facture est émise pour cette réservation : annulez-la avant de modifier.', 'صدرت فاتورة لهذا الحجز: ألغِها قبل التعديل.', 'Hay una factura emitida para esta reserva: anúlela antes de modificar.'],
  AMENDMENT_REASON: ['Motif de modification requis (3 à 1000 caractères).', 'سبب التعديل مطلوب (3 إلى 1000 حرف).', 'Motivo de modificación requerido (3 a 1000 caracteres).'],
  PAYMENT_NOT_CONFIRMED: ['L’argent n’est pas encore confirmé par le gérant/comptable : la remise des clés est bloquée.', 'المال لم يؤكده المسير/المحاسب بعد: تسليم المفاتيح ممنوع.', 'El dinero aún no está confirmado por el gerente/contable: la entrega de llaves está bloqueada.'],
  DEPOSIT_NOT_COLLECTED: ['La caution n’est pas encore encaissée (espèces ou virement) : la remise des clés est bloquée.', 'مبلغ الضمان لم يُقبض بعد (نقداً أو بتحويل): تسليم المفاتيح ممنوع.', 'La fianza aún no está cobrada (efectivo o transferencia): la entrega de llaves está bloqueada.'],
  DEPOSIT_METHOD: ['La caution se paie en espèces ou par virement uniquement — pas de chèque, pas de carte.', 'مبلغ الضمان نقداً أو بتحويل بنكي فقط — لا شيك ولا بطاقة.', 'La fianza se paga solo en efectivo o transferencia, sin cheque ni tarjeta.'],
  CAR_NOT_BOOKABLE: ['Cette voiture ne peut pas être louée maintenant (maintenance, arrêtée ou indisponible). Vérifiez son statut dans Voitures.', 'هذه السيارة لا يمكن كراؤها الآن (صيانة أو متوقفة أو غير متاحة). تحقق من حالتها في «السيارات».', 'Este coche no se puede alquilar ahora (mantenimiento, detenido o no disponible). Revise su estado en Coches.'],
  CAR_LOCATION_MISMATCH: ['Cette voiture n’est pas à ce lieu de départ. Choisissez son lieu ou une autre voiture.', 'هذه السيارة ليست في مكان الانطلاق هذا. اختر مكانها أو سيارة أخرى.', 'Este coche no está en este lugar de recogida. Elija su lugar u otro coche.'],
  MAINTENANCE_BLOCKS_HANDOVER: ['La voiture est en maintenance : remise des clés bloquée.', 'السيارة في الصيانة: تسليم المفاتيح ممنوع.', 'El coche está en mantenimiento: entrega de llaves bloqueada.'],
  EXPIRED_DOCUMENT_BLOCKS_HANDOVER: ['Un papier de la voiture est expiré : remise des clés bloquée jusqu’au renouvellement.', 'ورقة من أوراق السيارة منتهية: تسليم المفاتيح ممنوع حتى التجديد.', 'Un papel del coche está vencido: entrega bloqueada hasta renovarlo.'],
  HANDOVER_AFTER_SCHEDULED_RETURN: ['L’heure de retour prévue est déjà passée : modifiez les dates avant la remise.', 'وقت الرجوع المخطط فات بالفعل: عدّل التواريخ قبل التسليم.', 'La hora de devolución prevista ya pasó: cambie las fechas antes de entregar.'],
  CONFIRM_PAST_PICKUP: ['L’heure de départ est déjà passée : modifiez les dates ou annulez.', 'وقت الانطلاق فات بالفعل: عدّل التواريخ أو ألغِ.', 'La hora de recogida ya pasó: cambie las fechas o cancele.'],
  STAFF_CONFIRMATION_REQUIRED: ['Confirmez d’abord la réservation (bouton Confirmer), puis remettez les clés.', 'أكّد الحجز أولاً (زر التأكيد) ثم سلّم المفاتيح.', 'Confirme primero la reserva (botón Confirmar) y luego entregue las llaves.'],
  NO_SHOW_TOO_EARLY: ['Trop tôt pour l’absence : l’heure de départ n’est pas encore passée. Appelez le client d’abord.', 'مبكر جداً لعدم الحضور: وقت الانطلاق لم يفت بعد. اتصل بالزبون أولاً.', 'Demasiado pronto para la no presentación: la hora de recogida aún no pasó. Llame primero al cliente.'],
  NO_SHOW_INVALID_STATE: ['Absence impossible dans l’état actuel de cette réservation.', 'عدم الحضور غير ممكن في حالة الحجز الحالية.', 'No presentación no posible en el estado actual de esta reserva.'],
  CLIENT_BLOCKED: ['Ce client est bloqué : aucune nouvelle réservation. Un responsable doit le débloquer d’abord.', 'هذا الزبون محظور: لا حجز جديد. يجب أن يرفع مسؤول الحظر أولاً.', 'Este cliente está bloqueado: sin reservas nuevas. Un responsable debe desbloquearlo primero.'],
  TRASH_ACTIVE_CONTRACT: ['Contrat en cours (voiture sortie ou retour non réglé) : impossible de le mettre à la corbeille. Enregistrez le retour et terminez le contrat d’abord.', 'عقد جارٍ (السيارة خرجت أو الإرجاع غير مسوّى): لا يمكن وضعه في المهملات. سجّل الإرجاع وأنهِ العقد أولاً.', 'Contrato en curso (coche fuera o devolución sin liquidar): no se puede enviar a la papelera. Registre la devolución y complete el contrato primero.'],
  TRASH_CAR_HAS_BOOKINGS: ['Cette voiture a une réservation en cours : impossible de la mettre à la corbeille. Annulez ou terminez cette réservation d’abord.', 'لهذه السيارة حجز جارٍ: لا يمكن وضعها في المهملات. ألغِ هذا الحجز أو أنهِه أولاً.', 'Este coche tiene una reserva en curso: no se puede enviar a la papelera. Cancele o complete esa reserva primero.'],
  TRASH_CLIENT_HAS_BOOKINGS: ['Ce client a une réservation en cours : impossible de le mettre à la corbeille. Annulez ou terminez cette réservation d’abord.', 'لهذا الزبون حجز جارٍ: لا يمكن وضعه في المهملات. ألغِ هذا الحجز أو أنهِه أولاً.', 'Este cliente tiene una reserva en curso: no se puede enviar a la papelera. Cancele o complete esa reserva primero.'],
  CAR_TRASHED: ['Cette voiture est à la corbeille : restaurez-la d’abord.', 'هذه السيارة في المهملات: استرجعها أولاً.', 'Este coche está en la papelera: restáurelo primero.'],
  CLIENT_TRASHED: ['La fiche de ce client est à la corbeille : restaurez-la avant de réserver.', 'ملف هذا الزبون في المهملات: استرجعه قبل الحجز.', 'La ficha de este cliente está en la papelera: restáurela antes de reservar.'],
  CREATE_PAST_FROM: ['La date de départ ne peut pas être dans le passé.', 'تاريخ الانطلاق لا يمكن أن يكون في الماضي.', 'La fecha de inicio no puede estar en el pasado.'],
  UPDATE_PAST_FROM: ['La date de départ ne peut pas être déplacée dans le passé.', 'تاريخ الانطلاق لا يمكن نقله إلى الماضي.', 'La fecha de inicio no puede moverse al pasado.'],
  DISCOUNT_AMOUNT: ['Remise invalide : vérifiez le montant (il ne peut pas dépasser le total).', 'التخفيض غير صالح: تحقق من المبلغ (لا يمكن أن يتجاوز المجموع).', 'Descuento no válido: revise el importe (no puede superar el total).'],
  DISCOUNT_REASON: ['Motif de la remise requis.', 'سبب التخفيض مطلوب.', 'Motivo del descuento requerido.'],
  DISCOUNT_APPROVAL_REQUIRED: ['Cette remise nécessite l’approbation du gérant/propriétaire d’abord.', 'هذا التخفيض يحتاج موافقة المسير/المالك أولاً.', 'Este descuento necesita aprobación del gerente/propietario primero.'],
  CANCEL_VIA_WORKFLOW: ['Utilisez le bouton Annuler (avec le plan de remboursement), pas le statut.', 'استعمل زر الإلغاء (مع خطة إرجاع المال) لا الحالة.', 'Use el botón Cancelar (con el plan de reembolso), no el estado.'],
  CANCEL_REASON: ['Motif d’annulation requis (3 à 1000 caractères).', 'سبب الإلغاء مطلوب (3 إلى 1000 حرف).', 'Motivo de cancelación requerido (3 a 1000 caracteres).'],
  CANCEL_REFUND_DECISION: ['Choisissez d’abord la décision de remboursement.', 'اختر أولاً قرار إرجاع المال.', 'Elija primero la decisión de reembolso.'],
  CANCEL_AFTER_HANDOVER: ['La voiture est déjà sortie : annulation impossible, enregistrez le retour.', 'السيارة خرجت بالفعل: الإلغاء غير ممكن، سجّل الرجوع.', 'El coche ya salió: cancelación no posible, registre la devolución.'],
  CANCEL_NO_CASH_SESSION: ['Aucune session de caisse ouverte : ouvrez la caisse avant un remboursement en espèces.', 'لا جلسة صندوق مفتوحة: افتح الصندوق قبل إرجاع نقدي.', 'Sin sesión de caja abierta: abra la caja antes de un reembolso en efectivo.'],
  VOID_WITH_PAYMENTS: ['Impossible d’annuler : des paiements sont liés. Remboursez ou déliez d’abord.', 'لا يمكن الإلغاء: مدفوعات مرتبطة. أرجع المال أو افصلها أولاً.', 'No se puede anular: hay pagos vinculados. Reembolse o desvincule primero.'],
  OVERPAYMENT: ['Montant supérieur au reste à payer : enregistrez au maximum le reste affiché.', 'المبلغ أكبر من المتبقي: سجّل المتبقي المعروض كحد أقصى.', 'Importe superior al pendiente: registre como máximo el pendiente mostrado.'],
  EXPENSE_OVERPAY: ['Montant supérieur au reste de cette dépense.', 'المبلغ أكبر من متبقي هذه المصاريف.', 'Importe superior al resto de este gasto.'],
  EXPENSE_NO_CASH_SESSION: ['Aucune session de caisse ouverte. Ouvrez une session de caisse, ou choisissez un autre moyen de paiement.', 'لا توجد جلسة صندوق مفتوحة. افتح جلسة صندوق أولاً، أو اختر طريقة دفع أخرى.', 'No hay sesión de caja abierta. Abre una sesión de caja o elige otro método de pago.'],
  EXPENSE_IDEMPOTENCY_MISMATCH: ['Déjà enregistré — rien n’a été enregistré deux fois. Cette clé a déjà servi pour une autre dépense ; rechargez la liste avant de réessayer.', 'مسجل من قبل — لم يُسجل شيء مرتين. استُعمل هذا المفتاح لمصروف آخر؛ أعد تحميل القائمة قبل المحاولة مجددا.', 'Ya registrado: nada se registró dos veces. Esta clave ya se usó para otro gasto; recarga la lista antes de reintentarlo.'],
  NATURAL_DUPLICATE_SUSPECTED: ['Un enregistrement identique existe déjà aujourd’hui. Enregistrez-en un deuxième seulement s’il s’agit d’argent séparé — les factures de garage et papiers de voiture vont dans Entretien, pas ici.', 'يوجد تسجيل مماثل اليوم من قبل. سجل ثانيا فقط إذا كان مالا منفصلا — فواتير المرآب وأوراق السيارة مكانها الصيانة، لا هنا.', 'Ya existe un registro igual hoy. Registra un segundo solo si es dinero separado: las facturas del taller y los papeles del coche van en Mantenimiento, no aquí.'],
  SCHEDULE_MONEY_TYPE: ['Ceci se paie dans Papiers & argent récurrent, pas comme échéance d’entretien. Ajoutez-le là-bas pour ne pas le compter deux fois.', 'هذا يُدفع في الأوراق والمال المتكرر، لا كجدول صيانة. أضفه هناك حتى لا يُحسب مرتين.', 'Esto se paga en Papeles y dinero recurrente, no como calendario de mantenimiento. Añádelo allí para no contarlo dos veces.'],
  DAMAGE_RELEASE_CHARGE_PAID: ['De l’argent a déjà été enregistré pour des frais sur ce contrat, donc la retenue dégâts ne peut pas simplement être libérée. Réglez ou remboursez ces frais d’abord — rien n’a été changé.', 'سُجل مال من قبل مقابل رسوم في هذا العقد، فلا يمكن تحرير حجز الضرر ببساطة. سوِّ تلك الرسوم أو ردها أولا — لم يتغير شيء.', 'Ya se registró dinero por un cargo en este contrato, así que la retención por daños no puede liberarse sin más. Liquida o reembolsa ese cargo primero: nada cambió.'],
  EXPENSE_PAYMENT_IDEMPOTENCY_MISMATCH: ['Ce paiement a déjà été enregistré avec d’autres informations. Rechargez la liste avant de réessayer.', 'تم تسجيل هذه الدفعة من قبل بمعلومات مختلفة. أعد تحميل القائمة قبل المحاولة مجددا.', 'Este pago ya se registró con otros datos. Recarga la lista antes de reintentarlo.'],
  EXPENSE_HAS_PAYMENTS: ['Cette dépense a des paiements et ne peut pas être supprimée. Inversez un paiement erroné au lieu de supprimer la dépense.', 'هذا المصروف له مدفوعات ولا يمكن حذفه. اعكس الدفعة الخاطئة بدل حذف المصروف.', 'Este gasto tiene pagos y no se puede eliminar. Revierte un pago erróneo en lugar de eliminar el gasto.'],
  EXPENSE_AMOUNT_BELOW_PAID: ['Le montant ne peut pas être inférieur à ce qui a déjà été payé. Inversez un paiement d’abord, puis baissez le montant.', 'لا يمكن أن يكون المبلغ أقل مما تم دفعه بالفعل. اعكس دفعة أولاً ثم خفّض المبلغ.', 'El importe no puede ser menor que lo ya pagado. Revierte un pago primero y luego baja el importe.'],
  EXPENSE_EDIT_REASON_REQUIRED: ['Cette dépense a des paiements. Indiquez un motif (au moins 3 caractères) pour changer son montant, véhicule, type ou date.', 'هذا المصروف له مدفوعات. اذكر سبباً (3 أحرف على الأقل) لتغيير مبلغه أو مركبته أو نوعه أو تاريخه.', 'Este gasto tiene pagos. Indica un motivo (al menos 3 caracteres) para cambiar su importe, vehículo, tipo o fecha.'],
  EXPENSE_REVERSAL_REASON_REQUIRED: ['Indiquez un motif (au moins 3 caractères) pour inverser ce paiement.', 'اذكر سبباً (3 أحرف على الأقل) لعكس هذه الدفعة.', 'Indica un motivo (al menos 3 caracteres) para revertir este pago.'],
  EXPENSE_REVERSAL_FORBIDDEN: ['Seul le propriétaire, le gérant ou le comptable peut inverser un paiement de dépense.', 'المالك أو المسير أو المحاسب فقط يمكنه عكس دفعة مصروف.', 'Solo el propietario, el gerente o el contable puede revertir un pago de gasto.'],
  EXPENSE_REVERSAL_NO_SESSION: ['Aucune session ouverte pour recevoir l’argent inversé. Ouvrez une session, puis inversez le paiement.', 'لا توجد جلسة مفتوحة لاستقبال المال المعكوس. افتح جلسة ثم اعكس الدفعة.', 'No hay sesión abierta para recibir el dinero revertido. Abre una sesión y luego revierte el pago.'],
  EXPENSE_PAYMENT_REVERSED: ['Ce paiement a été inversé et ne peut pas être lié à une session.', 'تم عكس هذه الدفعة ولا يمكن ربطها بجلسة.', 'Este pago fue revertido y no se puede vincular a una sesión.'],
  RECURRING_PERIOD_ALREADY_PAID: ['Cette période est déjà enregistrée comme payée pour cette obligation. Rechargez la liste — l’enregistrer encore doublerait la trésorerie.', 'هذه الفترة مسجلة مدفوعة لهذا الالتزام. أعد تحميل القائمة — تسجيلها مجددا سيضاعف التدفق النقدي.', 'Este periodo ya está registrado como pagado para esta obligación. Recargue la lista: registrarlo otra vez duplicaría el flujo de caja.'],
  RECURRING_NEEDS_AMOUNT: ['Ajoutez d’abord le montant de la prime d’assurance (Ajouter une obligation), puis enregistrez le paiement.', 'أضف أولاً مبلغ قسط التأمين (إضافة التزام)، ثم سجّل الدفعة.', 'Añada primero el importe de la prima del seguro (Añadir obligación) y luego registre el pago.'],
  RECURRING_NOT_FOUND: ['Cette obligation n’existe plus. Rechargez la liste.', 'هذا الالتزام لم يعد موجوداً. أعد تحميل القائمة.', 'Esta obligación ya no existe. Recargue la lista.'],
  RECURRING_INVALID_PERIOD: ['Cette date n’est pas une période de cette obligation. Rechargez la liste.', 'هذا التاريخ ليس فترة من هذا الالتزام. أعد تحميل القائمة.', 'Esta fecha no es un periodo de esta obligación. Recargue la lista.'],
  NO_CASH_SESSION: ['Aucune session de caisse ouverte. Ouvrez la caisse d’abord, puis enregistrez ce paiement pour que le tiroir reste juste.', 'لا توجد جلسة صندوق مفتوحة. افتح الصندوق أولاً ثم سجّل هذه الدفعة ليبقى الصندوق صحيحاً.', 'No hay sesión de caja abierta. Abre la caja primero y luego registra este pago para que el cajón cuadre.'],
  RECURRING_OVERPAY: ['Ce montant dépasse ce que cette période doit encore. Si le montant a vraiment changé, modifiez d’abord le montant de l’obligation.', 'هذا المبلغ أكبر مما تبقى على هذه الفترة. إذا تغير المبلغ فعلاً، عدّل مبلغ الالتزام أولاً.', 'Este importe supera lo que este periodo aún debe. Si el importe cambió de verdad, edita primero el importe de la obligación.'],
  RECURRING_DUPLICATE_LOAN: ['Ce véhicule a déjà un prêt mensuel actif. Modifiez celui-là au lieu d’en ajouter un deuxième.', 'هذه السيارة لديها قرض شهري نشط مسبقاً. عدّل ذلك بدل إضافة ثانٍ.', 'Este vehículo ya tiene un préstamo mensual activo. Edita ese en lugar de añadir un segundo.'],
  RECURRING_DUPLICATE_KIND: ['Ce véhicule a déjà une obligation active de ce type. Modifiez celle-là au lieu d\'en ajouter une deuxième.', 'هذه السيارة لديها بالفعل التزام نشط من هذا النوع. عدّلوا ذلك الالتزام بدل إضافة ثانٍ.', 'Este vehículo ya tiene una obligación activa de este tipo. Edita esa en lugar de añadir una segunda.'],
  RECURRING_STRUCTURE_LOCKED: ['Cette obligation a déjà des périodes enregistrées : véhicule, type, fréquence et première date ne peuvent plus changer. Désactivez-la et ajoutez-en une nouvelle.', 'هذا الالتزام لديه فترات مسجلة: لا يمكن تغيير السيارة أو النوع أو التكرار أو أول تاريخ. عطّله وأضف التزاماً جديداً.', 'Esta obligación ya tiene periodos registrados: vehículo, tipo, frecuencia y primera fecha no pueden cambiar. Desactívala y añade una nueva.'],
  QUOTE_CURRENCY_MISMATCH: ['Ce devis n’est pas dans la devise du contrat. Réémettez le devis dans la devise du contrat avant de le convertir.', 'هذا العرض ليس بعملة العقد. أعد إصدار العرض بعملة العقد قبل تحويله.', 'Este presupuesto no está en la moneda del contrato. Vuelve a emitirlo en la moneda del contrato antes de convertirlo.'],
  QUOTE_TRANSITION_CONFLICT: ['Ce devis a changé pendant la mise à jour. Rechargez et réessayez.', 'تغير هذا العرض أثناء التحديث. أعد التحميل وحاول مجدداً.', 'Este presupuesto cambió durante la actualización. Recarga e inténtalo de nuevo.'],
  INVOICE_PENDING_CHARGES: ['Des frais de ce contrat attendent encore une décision. Approuvez-les ou rejetez-les d’abord, puis émettez la facture.', 'بعض رسوم هذا العقد ما زالت تنتظر قراراً. وافق عليها أو ارفضها أولاً ثم أصدر الفاتورة.', 'Algunos cargos de este contrato aún esperan decisión. Apruébalos o recházalos primero y luego emite la factura.'],
  INVOICE_VOID_CONFLICT: ['Cette facture a changé pendant l’annulation. Rechargez et réessayez.', 'تغيرت هذه الفاتورة أثناء الإلغاء. أعد التحميل وحاول مجدداً.', 'Esta factura cambió durante la anulación. Recarga e inténtalo de nuevo.'],
  INVOICE_DELIVERY_CONFLICT: ['Cette facture a changé pendant l’enregistrement de l’envoi. Rechargez et réessayez.', 'تغيرت هذه الفاتورة أثناء تسجيل الإرسال. أعد التحميل وحاول مجدداً.', 'Esta factura cambió al registrar el envío. Recarga e inténtalo de nuevo.'],
  CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: ['Cette clé a déjà servi pour une autre opération de crédit client. Rechargez avant de réessayer.', 'استُعمل هذا المفتاح مسبقاً لعملية رصيد عميل أخرى. أعد التحميل قبل المحاولة مجدداً.', 'Esta clave ya se usó para otra operación de crédito del cliente. Recarga antes de reintentarlo.'],
  MONEY_MASKED: ['Les montants ne sont pas affichés pour le rôle mécanicien.', 'المبالغ لا تظهر لدور الميكانيكي.', 'Los importes no se muestran para el rol de mecánico.'],
  SCHEDULE_DELETE_FORBIDDEN: ['Seul le propriétaire ou le gérant peut supprimer une échéance d’entretien.', 'المالك أو المسير فقط يمكنه حذف جدول صيانة.', 'Solo el propietario o el gerente puede eliminar un calendario de mantenimiento.'],
  AMOUNT_TOO_LARGE: ['Montant trop grand : vérifiez les chiffres (maximum 10 000 000 MAD).', 'المبلغ كبير جداً: تحقق من الأرقام (الحد الأقصى 10000000 درهم).', 'Importe demasiado grande: revise las cifras (máximo 10.000.000 MAD).'],
  BALANCE_OUTSTANDING: ['Il reste un solde dû : réglez-le ou écrivez pourquoi le contrat se termine avec un solde.', 'يبقى مبلغ مستحق: سوِّه أو اكتب لماذا ينتهي العقد مع مبلغ مستحق.', 'Queda un saldo debido: liquídelo o escriba por qué el contrato termina con saldo.'],
  BREAKDOWN_INVALID_STATE: ['Panne impossible dans l’état actuel : la voiture doit être sortie (réservation en cours).', 'العطل غير ممكن في الحالة الحالية: يجب أن تكون السيارة خرجت (حجز جارٍ).', 'Avería no posible en el estado actual: el coche debe estar fuera (reserva en curso).'],
  DEPOSIT_SETTLEMENT_REQUIRED: ['Réglez la caution (rendu / gardé) avant de terminer le contrat.', 'سوِّ مبلغ الضمان (مُرجع / محتفظ به) قبل إنهاء العقد.', 'Liquide la fianza (devuelta / retenida) antes de completar el contrato.'],
  DEPOSIT_SETTLEMENT_HELD_MISMATCH: ['Le montant détenu ne correspond pas à la caution encaissée : vérifiez les paiements.', 'المبلغ المحتجز لا يطابق مبلغ الضمان المقبوض: تحقق من الأداءات.', 'El importe retenido no coincide con la fianza cobrada: revise los pagos.'],
  DEPOSIT_SETTLEMENT_KEPT_MISMATCH: ['Le montant gardé ne correspond pas aux frais approuvés : vérifiez les frais.', 'المبلغ المحتفظ به لا يطابق الرسوم الموافق عليها: تحقق من الرسوم.', 'El importe conservado no coincide con los cargos aprobados: revise los cargos.'],
  DEPOSIT_SETTLEMENT_NO_CASH_SESSION: ['Aucune session de caisse ouverte pour rendre la caution en espèces : ouvrez la caisse.', 'لا جلسة صندوق مفتوحة لإرجاع مبلغ الضمان نقداً: افتح الصندوق.', 'Sin sesión de caja abierta para devolver la fianza en efectivo: abra la caja.'],
  DEPOSIT_SETTLEMENT_NO_BANK_SESSION: ['Aucune session bancaire ouverte : le remboursement par virement restera en attente.', 'لا جلسة بنكية مفتوحة: إرجاع المال بتحويل سيبقى في الانتظار.', 'Sin sesión bancaria abierta: el reembolso por transferencia quedará pendiente.'],
  DEPOSIT_DISPOSITION_CONFLICT: ['Choisissez soit le règlement de la caution, soit son sort hors système — pas les deux.', 'اختر إما تسوية مبلغ الضمان أو مصيره خارج النظام — لا الاثنين.', 'Elija la liquidación de la fianza o su destino fuera del sistema, no ambos.'],
  OVERLAP_EXCEPTION_FORBIDDEN: ['Seul le propriétaire/gérant peut forcer un chevauchement de dates.', 'المالك/المسير فقط يمكنه فرض تعارض التواريخ.', 'Solo el propietario/gerente puede forzar un solape de fechas.'],
  OVERLAP_EXCEPTION_REASON: ['Motif de l’exception requis (3 à 1000 caractères).', 'سبب الاستثناء مطلوب (3 إلى 1000 حرف).', 'Motivo de la excepción requerido (3 a 1000 caracteres).'],
  ELIGIBILITY_WARNING: ['Avertissement d’éligibilité : vérifiez l’âge/permis du client. Un responsable peut autoriser avec un motif.', 'تحذير الأهلية: تحقق من عمر الزبون/رخصته. يمكن لمسؤول أن يسمح مع ذكر السبب.', 'Aviso de elegibilidad: revise la edad/licencia del cliente. Un responsable puede autorizar con un motivo.'],
  OWNER_CONTROL_INVALID: ['Réglage du propriétaire invalide : vérifiez les montants et le motif.', 'إعداد المالك غير صالح: تحقق من المبالغ والسبب.', 'Ajuste del propietario no válido: revise los importes y el motivo.'],
  TEMP_BOOKING: ['Réservation temporaire : elle ne peut pas être traitée comme un contrat confirmé.', 'حجز مؤقت: لا يمكن معالجته كعقد مؤكد.', 'Reserva temporal: no se puede tratar como un contrato confirmado.'],
  BREAKDOWN_REPLACEMENT_INVALID: ['Remplacement après panne invalide : vérifiez la voiture et les dates.', 'الاستبدال بعد العطل غير صالح: تحقق من السيارة والتواريخ.', 'Reemplazo tras avería no válido: revise el coche y las fechas.'],
  AMENDMENT_CORRECTION: ['Correction de modification invalide : vérifiez les dates et le motif.', 'تصحيح التعديل غير صالح: تحقق من التواريخ والسبب.', 'Corrección de modificación no válida: revise las fechas y el motivo.'],
  REFUND_FAILED: ['Le remboursement a échoué : vérifiez le paiement puis réessayez.', 'فشل إرجاع المال: تحقق من الدفع ثم حاول مجددا.', 'El reembolso falló: revise el pago e inténtelo de nuevo.'],
  LOCATION_IN_USE: ['Un lieu avec ce nom existe déjà pour cette agence, ou ce lieu est encore utilisé.', 'مكان بهذا الاسم موجود مسبقا لهذه الوكالة، أو هذا المكان ما زال مستعملا.', 'Ya existe un lugar con este nombre para esta agencia, o este lugar aún se usa.'],
  COUNTRY_IN_USE: ['Un pays avec ce nom existe déjà pour cette agence, ou ce pays a encore des lieux.', 'بلد بهذا الاسم موجود مسبقا لهذه الوكالة، أو هذا البلد ما زال له أماكن.', 'Ya existe un país con este nombre para esta agencia, o este país aún tiene lugares.'],
  AGENT_IN_USE: ['Cet apporteur est encore utilisé et ne peut pas être supprimé.', 'هذا الوسيط ما زال مستعملا ولا يمكن حذفه.', 'Este agente aún se usa y no se puede eliminar.'],
  LAST_ADMIN: ['C’est le dernier administrateur : il ne peut pas être retiré.', 'هذا آخر مسؤول: لا يمكن حذفه.', 'Es el último administrador: no se puede eliminar.'],
  MUST_CHANGE_PASSWORD: ['Vous devez changer votre mot de passe avant de continuer.', 'يجب تغيير كلمة المرور قبل المتابعة.', 'Debes cambiar tu contraseña antes de continuar.'],
  INVALID_SUPPLIER: ['Agence introuvable : choisissez une agence valide.', 'الوكالة غير موجودة: اختر وكالة صالحة.', 'Agencia no encontrada: elija una agencia válida.'],
  CLIENT_ALREADY_LINKED: ['Ce client appartient déjà à une agence.', 'هذا الزبون ينتمي مسبقا إلى وكالة.', 'Este cliente ya pertenece a una agencia.'],
  DELIVERY_IN_PROGRESS: ['Cet envoi est déjà en cours. Attendez avant de réessayer.', 'هذا الإرسال جارٍ بالفعل. انتظر قبل إعادة المحاولة.', 'Este envío ya está en curso. Espera antes de reintentar.'],
  SIGN_NOT_SIGNABLE: ['Cette réservation ne peut pas être signée en ligne dans son état actuel.', 'هذا الحجز لا يمكن توقيعه عبر الإنترنت في حالته الحالية.', 'Esta reserva no se puede firmar en línea en su estado actual.'],
  SIGN_ALREADY_SIGNED: ['Cette réservation est déjà signée en ligne.', 'هذا الحجز موقّع مسبقا عبر الإنترنت.', 'Esta reserva ya está firmada en línea.'],
  AGENCY_CLOSED: ['L’agence est fermée sur ces dates et ne peut pas prendre de réservation. Choisissez d’autres dates.', 'الوكالة مغلقة في هذه التواريخ ولا يمكنها قبول حجز. اختر تواريخ أخرى.', 'La agencia está cerrada en esas fechas y no puede aceptar una reserva. Elige otras fechas.'],
  CAR_DATE_BLOCKED: ['Ce véhicule est indisponible sur ces dates. Choisissez d’autres dates ou un autre véhicule.', 'هذه السيارة غير متاحة في هذه التواريخ. اختر تواريخ أخرى أو سيارة أخرى.', 'Este vehículo no está disponible en esas fechas. Elige otras fechas u otro vehículo.'],
  DATE_BLOCK_OVERRIDE_FORBIDDEN: ['Seul le propriétaire/gérant peut réserver pendant une fermeture ou un blocage.', 'المالك/المسير فقط يمكنه الحجز أثناء الإغلاق أو الحظر.', 'Solo el propietario/gerente puede reservar durante un cierre o bloqueo.'],
  DATE_BLOCK_OVERRIDE_REASON: ['Motif requis (3 à 1000 caractères) pour réserver pendant une fermeture ou un blocage.', 'السبب مطلوب (3 إلى 1000 حرف) للحجز أثناء الإغلاق أو الحظر.', 'Motivo requerido (3 a 1000 caracteres) para reservar durante un cierre o bloqueo.'],
  WAITLIST_CONSENT_REQUIRED: ['Votre accord est requis pour vous contacter au sujet de la disponibilité.', 'موافقتكم مطلوبة للاتصال بكم بخصوص التوفر.', 'Tu consentimiento es necesario para contactarte sobre la disponibilidad.'],
  WAITLIST_CONTACT: ['Contact invalide : vérifiez l’e-mail ou le numéro WhatsApp.', 'جهة اتصال غير صالحة: تحقق من البريد أو رقم واتساب.', 'Contacto no válido: comprueba el correo o el número de WhatsApp.'],
  WAITLIST_DATES: ['Dates invalides pour la liste d’attente.', 'تواريخ غير صالحة لقائمة الانتظار.', 'Fechas no válidas para la lista de espera.'],
  WAITLIST_DATES_PAST: ['Ces dates sont déjà passées.', 'هذه التواريخ مرت بالفعل.', 'Esas fechas ya pasaron.'],
  WAITLIST_DATES_TOO_FAR: ['Ces dates sont trop éloignées pour la liste d’attente.', 'هذه التواريخ بعيدة جدا لقائمة الانتظار.', 'Esas fechas están demasiado lejos para la lista de espera.'],
  WAITLIST_SUPPLIER: ['Agence ou véhicule requis pour la liste d’attente.', 'الوكالة أو السيارة مطلوبة لقائمة الانتظار.', 'Agencia o vehículo requerido para la lista de espera.'],
  WAITLIST_CAR: ['Véhicule invalide pour la liste d’attente.', 'سيارة غير صالحة لقائمة الانتظار.', 'Vehículo no válido para la lista de espera.'],
  DATE_BLOCK_SCOPE: ['Type de blocage invalide (agence ou véhicule).', 'نوع الحظر غير صالح (وكالة أو سيارة).', 'Tipo de bloqueo no válido (agencia o vehículo).'],
  DATE_BLOCK_CAR: ['Choisissez le véhicule à bloquer.', 'اختر السيارة المراد حظرها.', 'Elige el vehículo a bloquear.'],
  DATE_BLOCK_REASON: ['Motif de blocage invalide.', 'سبب الحظر غير صالح.', 'Motivo de bloqueo no válido.'],
  DATE_BLOCK_LABEL: ['Libellé de blocage trop long.', 'تسمية الحظر طويلة جدا.', 'Etiqueta de bloqueo demasiado larga.'],
  DATE_BLOCK_DATES: ['Dates de blocage invalides : la fin doit être après le début.', 'تواريخ الحظر غير صالحة: يجب أن تكون النهاية بعد البداية.', 'Fechas de bloqueo no válidas: el fin debe ser después del inicio.'],
  BOOKING_CONFLICT: ['Le véhicule n’est plus disponible aux dates sélectionnées : une autre réservation ou un blocage occupe ces dates. Choisissez d’autres dates ou un autre véhicule.', 'السيارة لم تعد متاحة في التواريخ المختارة: حجز آخر أو حظر يشغل هذه التواريخ. اختر تواريخ أخرى أو سيارة أخرى.', 'El vehículo ya no está disponible en las fechas seleccionadas: otra reserva o un bloqueo ocupa esas fechas. Elige otras fechas u otro vehículo.'],
}

export interface LocalizedError {
  message: string
  code: string
  /** true when a specific translation was found (not the generic) */
  specific: boolean
}

const slugCode = (message: string): string => message
  .replace(/[^A-Za-z0-9]+/g, '_')
  .replace(/^_+|_+$/g, '')
  .slice(0, 80)
  .toUpperCase() || 'ERROR'

export const localizeErrorMessage = (raw: string, status: number, lang: Lang): LocalizedError => {
  const message = raw.trim()
  let code: string | undefined
  let text = message
  const coded = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/s.exec(message)
  if (coded) {
    code = coded[1]
    text = coded[2].trim()
  }
  const done = (translated: string, specific = true): LocalizedError => ({
    message: translated,
    code: code || slugCode(text),
    specific,
  })

  if (code && CODED[code]) {
return done(pick(CODED[code], lang))
  }

  const exact = EXACT[text] || EXACT[message]
  if (exact) {
return done(pick(exact, lang))
}

  let match = /^Invalid (.+)$/.exec(text)
  if (match) {
    const translated = invalidNoun(match[1].replace(/\.$/, ''), lang)
    if (translated) {
return done(translated)
}
  }
  match = /^Invalid ([A-Za-z][A-Za-z0-9_.]*)$/.exec(text)
  if (match && !NOUNS[match[1]]) {
    if (lang === 'fr') {
return done(`Valeur invalide : ${match[1]}.`)
}
    if (lang === 'ar') {
return done(`قيمة غير صالحة: ${match[1]}.`)
}
    return done(`Valor no válido: ${match[1]}.`)
  }
  match = /^(.+) not found$/.exec(text)
  if (match) {
    const translated = notFoundNoun(match[1], lang)
    if (translated) {
return done(translated)
}
  }
  match = /^(.+) is required$/.exec(text) || /^(.+) required$/.exec(text)
  if (match) {
    const translated = requiredNoun(match[1], lang)
    if (translated) {
return done(translated)
}
  }
  match = /^Forbidden: You cannot (\w+) (.+)$/.exec(text)
  if (match) {
    const verb = VERBS[match[1]]
    const object = OBJECTS[match[2].replace(/\.$/, '')]
    if (verb && object) {
      if (lang === 'fr') {
return done(`Action non autorisée : ${pick(verb, lang)} ${pick(object, lang)}.`)
}
      if (lang === 'ar') {
return done(`إجراء غير مسموح: ${pick(verb, lang)} ${pick(object, lang)}.`)
}
      return done(`Acción no permitida: ${pick(verb, lang)} ${pick(object, lang)}.`)
    }
    return done(genericFor(403, lang))
  }
  if (/^Forbidden/.test(text)) {
return done(genericFor(403, lang))
}
  if (/^Counter agents cannot/.test(text)) {
return done(genericFor(403, lang))
}

  for (const [pattern, triple] of TEMPLATES) {
    const found = pattern.exec(text)
    if (found) {
      return done(pick(triple, lang).replace(/\$(\d)/g, (_, i) => found[Number(i)] || ''))
    }
  }

  // Long tail: localized generic — English never leaks, and `code`
  // keeps the specific reason available for support/logs.
  return done(genericFor(status, lang), false)
}

/**
 * Express middleware: localizes /api error bodies for fr/ar/es.
 * English (and unknown) requests pass through untouched.
 */
export const errorLocalization = (req: Request, res: Response, next: NextFunction) => {
  if (!req.path.startsWith('/api')) {
    next()
    return
  }
  // Resolved lazily at send time: route params (:language) are only
  // parsed after this middleware runs.
  const langOrEn = () => resolveRequestLanguage(req)
  const originalSend = res.send.bind(res)
  const originalJson = res.json.bind(res)
  const originalSendStatus = res.sendStatus.bind(res)
  let transformed = false

  const transform = (body: unknown, lang: Lang): unknown => {
    if (res.statusCode < 400) {
return body
}
    if (typeof body === 'string' && body.trim()) {
      // A JSON string produced by res.json is handled in json() below.
      const localized = localizeErrorMessage(body, res.statusCode, lang)
      return { message: localized.message, code: localized.code }
    }
    if (body && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as { message?: unknown }).message === 'string') {
      const record = body as Record<string, unknown>
      // Already coded (R22 sendApiError localizes itself) — leave it.
      if (typeof record.code === 'string' && record.code) {
return body
}
      const localized = localizeErrorMessage(record.message as string, res.statusCode, lang)
      return {
        ...record,
        message: localized.message,
        code: localized.code,
      }
    }
    return body
  }

  res.json = ((body: unknown) => {
    const language = langOrEn()
    if (!transformed && res.statusCode >= 400 && language !== 'en') {
      transformed = true
      return originalJson(transform(body, language as Lang))
    }
    return originalJson(body)
  }) as Response['json']

  res.send = ((body?: unknown) => {
    const language = langOrEn()
    if (!transformed && res.statusCode >= 400 && language !== 'en'
      && (typeof body === 'string' || (body && typeof body === 'object'))) {
      transformed = true
      return originalSend(transform(body, language as Lang))
    }
    return originalSend(body as never)
  }) as Response['send']

  res.sendStatus = ((status: number) => {
    const language = langOrEn()
    if (status >= 400 && language !== 'en') {
      const lang = language as Lang
      transformed = true
      res.status(status)
      return originalJson({
        message: genericFor(status, lang),
        code: `HTTP_${status}`,
      })
    }
    return originalSendStatus(status)
  }) as Response['sendStatus']

  next()
}
