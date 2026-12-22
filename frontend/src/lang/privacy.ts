import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'
import env from '@/config/env.config'

const strings = new LocalizedStrings({
  fr: {
    TITLE: 'Politique de confidentialité',
    PRIVACY_POLICY: `Politique de confidentialité — ${env.WEBSITE_NAME}
Version en cours de relecture juridique. Contact données personnelles : ${env.CONTACT_EMAIL}.

1. Qui traite vos données
L'agence de location est responsable des données du contrat de location. La plateforme traite les données nécessaires au fonctionnement du service de réservation pour le compte des agences et pour sa propre gestion (compte, sécurité, support). Le traitement est encadré par la loi marocaine 09-08 relative à la protection des données personnelles.

2. Données collectées
Compte et réservation : nom, e-mail, téléphone, dates, véhicule, montants. Documents de location : CIN/passeport, permis de conduire, signature, photos d'inspection du véhicule. Paiement : déclarations de virement WhatsApp et enregistrements de paiement (aucun numéro de carte n'est stocké par la plateforme ; si un paiement en ligne est activé, il est traité par le prestataire affiché). Technique : journaux de sécurité et cookies nécessaires ; mesure d'audience du site public par Histats (cookies, adresse IP, navigateur, pages consultées, site référent) pour des statistiques de visite ; l'inscription à la newsletter, si vous la demandez, n'utilise votre e-mail que pour cette newsletter.

3. Finalités
Gérer la réservation et le contrat, confirmer les paiements, prévenir la fraude et les impayés, assurer le support, respecter les obligations légales et comptables de l'agence, et mesurer l'audience du site public.

4. Partage
Avec l'agence concernée et son personnel autorisé, et les prestataires techniques nécessaires (hébergement, e-mail, paiement en ligne si activé, mesure d'audience Histats sur le site public). Aucune vente de données personnelles.

5. Conservation
Les données de contrat et de facturation sont conservées le temps des obligations légales et comptables applicables, puis supprimées ou archivées de façon restreinte. Les documents d'identité ne sont accessibles qu'au personnel autorisé.

6. Vos droits (loi 09-08)
Accès, rectification et opposition dans les conditions de la loi 09-08, via ${env.CONTACT_EMAIL}. Vous pouvez aussi saisir la CNDP (Commission Nationale de contrôle de la protection des Données à caractère Personnel).

7. Sécurité
Accès authentifié par rôle, mots de passe hachés, documents privés non publics. Signalez tout incident à ${env.CONTACT_EMAIL}.`,
  },
  ar: {
    TITLE: 'سياسة الخصوصية',
    PRIVACY_POLICY: `سياسة الخصوصية — ${env.WEBSITE_NAME}
نسخة قيد المراجعة القانونية. تواصل المعطيات الشخصية: ${env.CONTACT_EMAIL}.

1. من يعالج معطياتك
وكالة الكراء مسؤولة عن معطيات عقد الكراء. تعالج المنصة المعطيات اللازمة لتشغيل خدمة الحجز لحساب الوكالات ولتدبيرها الخاص (الحساب، الأمان، الدعم). تخضع المعالجة للقانون المغربي 09-08 المتعلق بحماية المعطيات الشخصية.

2. المعطيات المجموعة
الحساب والحجز: الاسم، البريد، الهاتف، التواريخ، السيارة، المبالغ. وثائق الكراء: CIN/جواز السفر، رخصة السياقة، التوقيع، صور معاينة السيارة. الدفع: تصريحات تحويل WhatsApp وسجلات الدفع (لا تخزّن المنصة أي رقم بطاقة؛ وإذا فُعّل الدفع عبر الإنترنت عالجه المزود المعروض). تقنيًا: سجلات الأمان والكوكيز الضرورية؛ وقياس جمهور الموقع العمومي عبر Histats (كوكيز، عنوان IP، المتصفح، الصفحات المزارة، الموقع المُحيل) لإحصائيات الزيارة؛ والنشرة البريدية إن طلبتها تستعمل بريدك لها فقط.

3. الأغراض
تدبير الحجز والعقد، تأكيد المدفوعات، الوقاية من الاحتيال وعدم الدفع، الدعم، واحترام الالتزامات القانونية والمحاسبية للوكالة، وقياس جمهور الموقع العمومي.

4. المشاركة
مع الوكالة المعنية وموظفيها المخوّلين والمزودين التقنيين اللازمين (الاستضافة، البريد، الدفع عبر الإنترنت إن فُعّل، قياس الجمهور Histats على الموقع العمومي). لا بيع للمعطيات الشخصية.

5. الاحتفاظ
تُحفظ معطيات العقد والفوترة مدة الالتزامات القانونية والمحاسبية المعمول بها ثم تُحذف أو تُؤرشف بشكل مقيّد. وثائق الهوية متاحة فقط للموظفين المخوّلين.

6. حقوقك (القانون 09-08)
الولوج والتصحيح والاعتراض وفق شروط القانون 09-08 عبر ${env.CONTACT_EMAIL}. يمكنك أيضًا مراسلة CNDP.

7. الأمان
ولوج موثّق حسب الدور، كلمات سر مجزّأة، وثائق خاصة غير علنية. بلّغ عن أي حادث إلى ${env.CONTACT_EMAIL}.`,
  },
  en: {
    TITLE: 'Privacy Policy',
    PRIVACY_POLICY: `Privacy Policy — ${env.WEBSITE_NAME}
Version under legal review. Personal-data contact: ${env.CONTACT_EMAIL}.

1. Who processes your data
The rental agency is responsible for rental-contract data. The platform processes the data needed to run the booking service for agencies and for its own management (account, security, support). Processing is governed by Moroccan Law 09-08 on personal-data protection.

2. Data collected
Account and booking: name, email, phone, dates, car, amounts. Rental documents: CIN/passport, driving licence, signature, vehicle inspection photos. Payment: WhatsApp transfer declarations and payment records (the platform stores no card numbers; if online payment is enabled it is processed by the displayed provider). Technical: security logs and necessary cookies; audience measurement on the public website by Histats (cookies, IP address, browser, pages viewed, referring site) for visit statistics; the newsletter, if you request it, uses your email only for that newsletter.

3. Purposes
Manage the booking and contract, confirm payments, prevent fraud and non-payment, provide support, meet the agency's legal and accounting obligations, and measure the public website's audience.

4. Sharing
With the agency concerned and its authorised staff, and necessary technical providers (hosting, email, online payment if enabled, Histats audience measurement on the public website). Personal data is never sold.

5. Retention
Contract and invoicing data are kept for the applicable legal/accounting period, then deleted or restricted-archived. Identity documents are accessible only to authorised staff.

6. Your rights (Law 09-08)
Access, rectification and opposition under Law 09-08 via ${env.CONTACT_EMAIL}. You may also contact the CNDP.

7. Security
Role-based authenticated access, hashed passwords, private non-public documents. Report incidents to ${env.CONTACT_EMAIL}.`,
  },
  es: {
    TITLE: 'Política de privacidad',
    PRIVACY_POLICY: `Política de privacidad — ${env.WEBSITE_NAME}
Versión en revisión jurídica. Contacto de datos personales: ${env.CONTACT_EMAIL}.

1. Quién trata sus datos
La agencia responde de los datos del contrato. La plataforma trata los datos necesarios para el servicio de reserva para las agencias y su propia gestión (cuenta, seguridad, soporte). El tratamiento se rige por la ley marroquí 09-08.

2. Datos recogidos
Cuenta y reserva: nombre, correo, teléfono, fechas, coche, importes. Documentos: CIN/pasaporte, permiso, firma, fotos de inspección. Pago: declaraciones de transferencia WhatsApp y registros (la plataforma no guarda números de tarjeta; si el pago en línea está activado lo procesa el proveedor mostrado). Técnico: registros de seguridad y cookies necesarias; medición de audiencia del sitio público con Histats (cookies, dirección IP, navegador, páginas visitadas, sitio de referencia) para estadísticas de visitas; el boletín, si lo pide, usa su correo solo para eso.

3. Finalidades
Gestionar reserva y contrato, confirmar pagos, prevenir fraude e impagos, soporte y obligaciones legales/contables de la agencia y medir la audiencia del sitio público.

4. Cesión
A la agencia y su personal autorizado y proveedores técnicos necesarios (alojamiento, correo, pago en línea si está activado, medición de audiencia Histats en el sitio público). Nunca se venden datos personales.

5. Conservación
Datos de contrato y facturación durante el plazo legal/contable aplicable, luego supresión o archivo restringido. Documentos de identidad solo para personal autorizado.

6. Sus derechos (ley 09-08)
Acceso, rectificación y oposición según la ley 09-08 vía ${env.CONTACT_EMAIL}. También puede acudir a la CNDP.

7. Seguridad
Acceso autenticado por rol, contraseñas con hash, documentos privados. Informe incidentes a ${env.CONTACT_EMAIL}.`,
  },
})

langHelper.setLanguage(strings)
export { strings }
