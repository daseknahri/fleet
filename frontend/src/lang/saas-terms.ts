import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'
import env from '@/config/env.config'

const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Conditions SaaS pour agences',
    SAAS_TERMS: `Conditions d'abonnement SaaS pour agences — ${env.WEBSITE_NAME}
Version en cours de relecture juridique. Entité de facturation (raison sociale, ICE, RC, IF, patente, adresse) : à compléter dans la configuration avant la première facture fiscale. Contact : ${env.CONTACT_EMAIL}.

1. Objet
Abonnement mensuel au logiciel de gestion de location (réservations, flotte, paiements WhatsApp/espèces, factures, rapports), hébergé en installation dédiée par agence.

2. Essai et prix
Période d'essai selon l'offre affichée. Le prix fondateur affiché est proposé tant qu'il n'est pas décidé par le propriétaire ; le prix applicable est celui confirmé par écrit à la commande. Frais d'installation éventuels confirmés de la même façon.

3. Paiement manuel
Paiement par espèces ou virement sur le RIB communiqué par écrit, enregistré dans le système par l'administrateur plateforme. Une facture SaaS est émise pour chaque période ; elle n'est un document fiscal complet qu'une fois l'entité de facturation renseignée.

4. Retard, grâce, pause
Rappels dans l'application avant et après échéance. Délai de grâce selon l'offre (14 jours par défaut). Après la grâce et un avis écrit, l'accès à la création de nouvelles réservations/véhicules peut être mis en pause ou suspendu jusqu'à régularisation ; les données restent consultables et exportables. Par défaut technique, l'application avertit sans bloquer tant que le mode d'application forcée n'est pas activé explicitement.

5. Données de l'agence
Les données clients/contrats appartiennent à l'agence. À la sortie, export des données principales dans un format exploitable, puis suppression selon les obligations légales.

6. Disponibilité et support
Service fourni avec diligence raisonnable, sans engagement de disponibilité chiffré tant qu'aucun SLA écrit n'est signé. Support via ${env.CONTACT_EMAIL} aux heures communiquées.

7. Évolution des prix et résiliation
Tout changement de prix est notifié au moins 30 jours avant application. Chaque partie peut résilier à la fin d'une période payée, par écrit.

8. Responsabilité et droit applicable
Responsabilité limitée dans la mesure permise par le droit marocain. Droit marocain, tribunaux marocains compétents après tentative amiable.`,
  },
  ar: {
    TITLE: 'شروط SaaS للوكالات',
    SAAS_TERMS: `شروط اشتراك SaaS للوكالات — ${env.WEBSITE_NAME}
نسخة قيد المراجعة القانونية. كيان الفوترة (الاسم، ICE، RC، IF، الباتنتا، العنوان): يُكمل في الإعدادات قبل أول فاتورة ضريبية. التواصل: ${env.CONTACT_EMAIL}.

1. الموضوع
اشتراك شهري في برنامج تدبير الكراء (الحجوزات، الأسطول، مدفوعات WhatsApp/النقد، الفواتير، التقارير) مستضاف في تثبيت مخصص لكل وكالة.

2. التجربة والسعر
فترة تجربة حسب العرض المعروض. سعر المؤسس المعروض مقترح ما لم يقرره المالك؛ السعر المطبق هو المؤكد كتابة عند الطلب. رسوم الإعداد إن وجدت تؤكد بنفس الطريقة.

3. الدفع اليدوي
الدفع نقدًا أو تحويلًا إلى RIB المبلّغ كتابة، ويسجله مسؤول المنصة في النظام. تصدر فاتورة SaaS لكل فترة؛ ولا تكون وثيقة ضريبية كاملة إلا بعد ملء كيان الفوترة.

4. التأخير والسماح والإيقاف
تذكيرات داخل التطبيق قبل الاستحقاق وبعده. فترة سماح حسب العرض (14 يومًا افتراضيًا). بعد السماح وإشعار كتابي، يمكن إيقاف إنشاء حجوزات/سيارات جديدة حتى التسوية؛ تبقى المعطيات قابلة للاطلاع والتصدير. تقنيًا افتراضيًا، يحذّر التطبيق دون حجب ما لم يُفعّل وضع التنفيذ القسري صراحة.

5. معطيات الوكالة
معطيات العملاء/العقود ملك للوكالة. عند الخروج، تصدير المعطيات الرئيسية بصيغة قابلة للاستغلال ثم حذف وفق الالتزامات القانونية.

6. التوفر والدعم
خدمة بعناية معقولة دون التزام توفر رقمي ما لم يوقّع SLA كتابي. الدعم عبر ${env.CONTACT_EMAIL} في الأوقات المبلّغة.

7. تطور الأسعار والإنهاء
يُبلّغ أي تغيير سعر قبل 30 يومًا على الأقل من تطبيقه. يمكن لكل طرف الإنهاء في نهاية فترة مدفوعة كتابة.

8. المسؤولية والقانون
مسؤولية محدودة في حدود ما يسمح به القانون المغربي. القانون المغربي والقضاء المغربي المختص بعد محاولة ودية.`,
  },
  en: {
    TITLE: 'SaaS terms for agencies',
    SAAS_TERMS: `SaaS subscription terms for agencies — ${env.WEBSITE_NAME}
Version under legal review. Invoicing entity (legal name, ICE, RC, IF, patente, address): to be completed in configuration before the first fiscal invoice. Contact: ${env.CONTACT_EMAIL}.

1. Scope
Monthly subscription to the rental-management software (bookings, fleet, WhatsApp/cash payments, invoices, reports), hosted as a dedicated deployment per agency.

2. Trial and price
Trial period as displayed in the offer. The displayed founding price is proposed until ruled by the owner; the applicable price is the one confirmed in writing at order. Any setup fee is confirmed the same way.

3. Manual payment
Payment in cash or by transfer to the RIB communicated in writing, recorded in the system by the platform admin. A SaaS invoice is issued per period; it is only a complete fiscal document once the invoicing entity is filled in.

4. Late payment, grace, pause
In-app reminders before and after the due date. Grace period as per the offer (14 days by default). After grace and written notice, creating new bookings/cars may be paused or suspended until settled; data remains viewable and exportable. Technically by default the app warns without blocking unless enforcement mode is explicitly enabled.

5. Agency data
Customer/contract data belongs to the agency. On exit, export of the main data in a usable format, then deletion per legal obligations.

6. Availability and support
Service provided with reasonable diligence, with no numeric availability commitment unless a written SLA is signed. Support via ${env.CONTACT_EMAIL} at communicated hours.

7. Price changes and termination
Price changes are notified at least 30 days before applying. Either party may terminate at the end of a paid period, in writing.

8. Liability and governing law
Liability limited to the extent permitted by Moroccan law. Moroccan law, competent Moroccan courts after an amicable attempt.`,
  },
  es: {
    TITLE: 'Condiciones SaaS para agencias',
    SAAS_TERMS: `Condiciones de suscripción SaaS para agencias — ${env.WEBSITE_NAME}
Versión en revisión jurídica. Entidad de facturación (razón social, ICE, RC, IF, patente, dirección): a completar en la configuración antes de la primera factura fiscal. Contacto: ${env.CONTACT_EMAIL}.

1. Objeto
Suscripción mensual al software de gestión de alquiler (reservas, flota, pagos WhatsApp/efectivo, facturas, informes), en instalación dedicada por agencia.

2. Prueba y precio
Prueba según la oferta mostrada. El precio fundador mostrado es propuesto hasta que lo decida el propietario; el precio aplicable es el confirmado por escrito al pedir. La cuota de instalación se confirma igual.

3. Pago manual
Efectivo o transferencia al RIB comunicado por escrito, registrado por el administrador de la plataforma. Factura SaaS por período; solo es documento fiscal completo cuando la entidad esté completada.

4. Retraso, gracia, pausa
Recordatorios en la aplicación antes y después del vencimiento. Gracia según la oferta (14 días por defecto). Tras la gracia y aviso escrito, la creación de reservas/coches puede pausarse hasta regularizar; los datos siguen visibles y exportables. Por defecto técnico la aplicación avisa sin bloquear salvo activación explícita del modo forzoso.

5. Datos de la agencia
Los datos de clientes/contratos pertenecen a la agencia. A la salida, exportación en formato utilizable y supresión según obligaciones legales.

6. Disponibilidad y soporte
Servicio con diligencia razonable, sin compromiso numérico de disponibilidad salvo SLA escrito. Soporte vía ${env.CONTACT_EMAIL}.

7. Precios y terminación
Cambios de precio notificados con 30 días. Terminación al fin de un período pagado, por escrito.

8. Responsabilidad y ley
Responsabilidad limitada en la medida permitida por la ley marroquí. Ley marroquí, tribunales marroquíes tras intento amistoso.`,
  },
})

langHelper.setLanguage(strings)
export { strings }
