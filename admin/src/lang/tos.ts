import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'
import env from '@/config/env.config'

const strings = new LocalizedStrings({
  fr: {
    TITLE: "Conditions d'utilisation",
    TOS: `Conditions d'utilisation — ${env.WEBSITE_NAME}
Version en cours de relecture juridique. L'identité complète de l'exploitant (raison sociale, ICE, RC, IF, patente, adresse) sera publiée ici dès l'entité constituée ; en attendant, contact : ${env.CONTACT_EMAIL}.

1. Service
${env.WEBSITE_NAME} permet de consulter des véhicules de location proposés par des agences partenaires au Maroc et d'envoyer une demande de réservation. Une demande n'est confirmée qu'après validation par l'agence (message, WhatsApp ou confirmation dans le système). Tant qu'elle n'est pas confirmée, le véhicule n'est pas garanti.

2. Réservation et paiement
Fournissez des informations exactes (identité, permis, téléphone). Le paiement se fait selon ce que l'agence propose réellement : paiement sur place, virement déclaré par WhatsApp puis confirmé par le personnel, ou paiement en ligne uniquement s'il est affiché comme activé au moment de la réservation. Aucun paiement en ligne n'est promis lorsqu'il est désactivé. Une caution peut être demandée à la prise du véhicule selon le contrat.

3. Annulation (règle D2)
Annulation gratuite jusqu'à 24 heures avant l'heure de prise du véhicule. À moins de 24 heures, le premier jour de location est conservé. Les demandes d'annulation sont traitées par l'agence ; tout remboursement dû est effectué par le moyen convenu avec l'agence et tracé dans le système.

4. Conditions de location
Âge minimum, permis de conduire valide, pièce d'identité (CIN ou passeport) et conditions d'assurance selon le contrat signé à la prise du véhicule. Les extras (assurance, conducteur additionnel…) ne sont dus et couverts que s'ils figurent au contrat.

5. Responsabilité
L'agence de location est responsable du véhicule et du contrat de location. La plateforme est responsable du fonctionnement raisonnable du service de réservation. Rien dans ces conditions ne limite les droits que la loi marocaine vous reconnaît.

6. Données personnelles
Voir la politique de confidentialité (loi marocaine 09-08).

7. Droit applicable
Droit marocain. Tout litige relève des tribunaux marocains compétents, après tentative de résolution amiable via ${env.CONTACT_EMAIL}.

8. Modifications
Les modifications sont publiées sur cette page et s'appliquent aux réservations postérieures à leur publication.`,
  },
  ar: {
    TITLE: 'شروط الاستخدام',
    TOS: `شروط الاستخدام — ${env.WEBSITE_NAME}
نسخة قيد المراجعة القانونية. ستُنشر الهوية الكاملة للمشغّل (الاسم، ICE، RC، IF، الباتنتا، العنوان) هنا فور تأسيس الكيان؛ في الانتظار، التواصل: ${env.CONTACT_EMAIL}.

1. الخدمة
يتيح ${env.WEBSITE_NAME} الاطلاع على سيارات كراء تعرضها وكالات شريكة في المغرب وإرسال طلب حجز. لا يُؤكَّد الطلب إلا بعد موافقة الوكالة (رسالة أو WhatsApp أو تأكيد في النظام). قبل التأكيد، السيارة غير مضمونة.

2. الحجز والدفع
قدّم معلومات دقيقة (الهوية، رخصة السياقة، الهاتف). يتم الدفع حسب ما تعرضه الوكالة فعلًا: الدفع في عين المكان، أو تحويل يُصرَّح به عبر WhatsApp ويؤكده الموظفون، أو الدفع عبر الإنترنت فقط إذا ظهر مفعّلًا وقت الحجز. لا يُوعد بأي دفع عبر الإنترنت وهو معطّل. قد يُطلب مبلغ الضمان عند استلام السيارة حسب العقد.

3. الإلغاء (قاعدة D2)
الإلغاء مجاني حتى 24 ساعة قبل وقت استلام السيارة. داخل 24 ساعة، يُحتفظ باليوم الأول من الكراء. تعالج الوكالة طلبات الإلغاء؛ وأي مبلغ مستحق يُرد بالوسيلة المتفق عليها مع الوكالة ويُوثَّق في النظام.

4. شروط الكراء
السن الأدنى، رخصة سياقة صالحة، بطاقة هوية (CIN أو جواز سفر) وشروط التأمين حسب العقد الموقّع عند الاستلام. الإضافات (تأمين، سائق إضافي…) لا تُستحق ولا تُغطى إلا إذا وردت في العقد.

5. المسؤولية
وكالة الكراء مسؤولة عن السيارة وعقد الكراء. المنصة مسؤولة عن التشغيل المعقول لخدمة الحجز. لا شيء في هذه الشروط يحدّ من الحقوق التي يعترف لك بها القانون المغربي.

6. المعطيات الشخصية
انظر سياسة الخصوصية (القانون المغربي 09-08).

7. القانون المطبق
القانون المغربي. كل نزاع يختص به القضاء المغربي المختص، بعد محاولة حل ودي عبر ${env.CONTACT_EMAIL}.

8. التعديلات
تُنشر التعديلات على هذه الصفحة وتسري على الحجوزات اللاحقة لنشرها.`,
  },
  en: {
    TITLE: 'Terms of Service',
    TOS: `Terms of Service — ${env.WEBSITE_NAME}
Version under legal review. The operator's full identity (legal name, ICE, RC, IF, patente, address) will be published here once the entity exists; meanwhile, contact: ${env.CONTACT_EMAIL}.

1. Service
${env.WEBSITE_NAME} lets you browse rental cars offered by partner agencies in Morocco and send a booking request. A request is only confirmed once the agency validates it (message, WhatsApp, or in-system confirmation). Until confirmed, the car is not guaranteed.

2. Booking and payment
Provide accurate information (identity, licence, phone). Payment follows what the agency actually offers: pay on site, bank transfer declared by WhatsApp and confirmed by staff, or online payment only when shown as enabled at booking time. No online payment is promised while it is disabled. A deposit may be required at pickup under the contract.

3. Cancellation (rule D2)
Free cancellation until 24 hours before pickup time. Inside 24 hours, the first rental day is kept. Cancellation requests are handled by the agency; any refund due is made by the means agreed with the agency and recorded in the system.

4. Rental conditions
Minimum age, valid driving licence, ID (CIN or passport) and insurance terms as in the contract signed at pickup. Extras (insurance, additional driver…) are only due and covered when they appear in the contract.

5. Liability
The rental agency is responsible for the car and the rental contract. The platform is responsible for the reasonable operation of the booking service. Nothing in these terms limits rights Moroccan law gives you.

6. Personal data
See the privacy policy (Moroccan Law 09-08).

7. Governing law
Moroccan law. Disputes fall to the competent Moroccan courts, after an attempt at amicable resolution via ${env.CONTACT_EMAIL}.

8. Changes
Changes are published on this page and apply to bookings made after publication.`,
  },
  es: {
    TITLE: 'Términos de servicio',
    TOS: `Términos de servicio — ${env.WEBSITE_NAME}
Versión en revisión jurídica. La identidad completa del operador (razón social, ICE, RC, IF, patente, dirección) se publicará aquí cuando exista la entidad; mientras tanto, contacto: ${env.CONTACT_EMAIL}.

1. Servicio
${env.WEBSITE_NAME} permite consultar coches de alquiler de agencias asociadas en Marruecos y enviar una solicitud de reserva. La solicitud solo se confirma cuando la agencia la valida (mensaje, WhatsApp o confirmación en el sistema). Hasta entonces, el coche no está garantizado.

2. Reserva y pago
Facilite información exacta (identidad, permiso, teléfono). El pago sigue lo que la agencia ofrece realmente: pago en el sitio, transferencia declarada por WhatsApp y confirmada por el personal, o pago en línea solo si aparece activado al reservar. No se promete pago en línea mientras esté desactivado. Puede exigirse un depósito a la recogida según el contrato.

3. Cancelación (regla D2)
Cancelación gratuita hasta 24 horas antes de la recogida. Dentro de las 24 horas, se retiene el primer día de alquiler. La agencia trata las solicitudes; todo reembolso debido se hace por el medio acordado con la agencia y queda registrado.

4. Condiciones de alquiler
Edad mínima, permiso válido, documento de identidad (CIN o pasaporte) y seguro según el contrato firmado a la recogida. Los extras solo se deben y cubren si figuran en el contrato.

5. Responsabilidad
La agencia responde del coche y del contrato. La plataforma responde del funcionamiento razonable del servicio de reserva. Nada limita los derechos que le reconoce la ley marroquí.

6. Datos personales
Véase la política de privacidad (ley marroquí 09-08).

7. Ley aplicable
Ley marroquí. Los litigios corresponden a los tribunales marroquíes competentes, tras intentar una solución amistosa vía ${env.CONTACT_EMAIL}.

8. Cambios
Los cambios se publican en esta página y se aplican a reservas posteriores.`,
  },
})

langHelper.setLanguage(strings)
export { strings }
