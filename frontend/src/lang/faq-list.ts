import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    FAQ_TITLE: 'FAQ',
    MORE_QUESTIONS: 'Plus de questions ?',
    FAQ_DOCUMENTS_TITLE: 'De quels documents ai-je besoin pour louer un véhicule ?',
    FAQ_DOCUMENTS_TEXT: "Pour louer un véhicule, vous aurez généralement besoin d'un permis de conduire valide, d'une carte de crédit pour le paiement et le dépôt de garantie, ainsi que d'une preuve d'assurance. Des exigences supplémentaires peuvent varier en fonction de votre emplacement et du type de véhicule que vous louez.",
    FAQ_SERVICES_TITLE: 'Proposez-vous des services de livraison et de restitution ?',
    FAQ_SERVICES_TEXT: 'Oui, nous le faisons ! Nous proposons des services de livraison et de ramassage pratiques à divers endroits, notamment les aéroports, les hôtels, etc. Dites-nous simplement votre destination préférée et nous nous occuperons du reste.',
    FAQ_AGE_TITLE: "Y a-t-il une limite d'âge pour louer un véhicule ?",
    FAQ_AGE_TEXT: "Oui, l'âge minimum requis pour louer un véhicule est de 21 ans. Certains endroits ou types de véhicules peuvent exiger un âge plus élevé.",
    FAQ_CANCEL_TITLE: 'Que se passe-t-il si je dois annuler ma réservation ?',
    FAQ_CANCEL_TEXT: "Vous pouvez annuler gratuitement jusqu'à 24 h avant la prise en charge. Si vous annulez dans les dernières 24 h, le premier jour de location est conservé.",
  },
  ar: {
    FAQ_TITLE: 'الأسئلة الشائعة', MORE_QUESTIONS: 'مزيد من الأسئلة؟', FAQ_DOCUMENTS_TITLE: 'ما المستندات التي أحتاجها لاستئجار مركبة؟', FAQ_DOCUMENTS_TEXT: 'تحتاج عادةً إلى رخصة قيادة صالحة وبطاقة ائتمان ووثائق تأمين.', FAQ_SERVICES_TITLE: 'هل تقدمون خدمة التوصيل والاستلام؟', FAQ_SERVICES_TEXT: 'نعم، نقدم خدمات توصيل واستلام في مواقع مختلفة.', FAQ_AGE_TITLE: 'هل هناك حد أدنى للعمر؟', FAQ_AGE_TEXT: 'نعم — الحد الأدنى للعمر لاستئجار مركبة هو 21 عامًا. وقد تتطلب بعض المواقع أو أنواع المركبات عمرًا أعلى.', FAQ_CANCEL_TITLE: 'ماذا يحدث إذا أردت إلغاء الحجز؟', FAQ_CANCEL_TEXT: 'يمكنك الإلغاء مجانًا حتى 24 ساعة قبل الاستلام. وإذا ألغيت في آخر 24 ساعة، يُحتفظ بأجرة اليوم الأول.'
  },
  en: {
    FAQ_TITLE: 'FAQ',
    MORE_QUESTIONS: 'More questions?',
    FAQ_DOCUMENTS_TITLE: 'What documents do I need to rent a vehicle?',
    FAQ_DOCUMENTS_TEXT: "To rent a vehicle, you'll typically need a valid driver's license, a credit card for payment and security deposit, and proof of insurance. Additional requirements may vary depending on your location and the type of vehicle you're renting.",
    FAQ_SERVICES_TITLE: 'Do you offer delivery and pickup services?',
    FAQ_SERVICES_TEXT: "Yes, we do! We offer convenient delivery and pickup services to various locations, including airports, hotels, and more. Just let us know your preferred location, and we'll take care of the rest.",
    FAQ_AGE_TITLE: 'Is there an age requirement for renting a vehicle?',
    FAQ_AGE_TEXT: 'Yes — the minimum age to rent a vehicle is 21. Some locations or vehicle types may require a higher age.',
    FAQ_CANCEL_TITLE: 'What happens if I need to cancel my reservation?',
    FAQ_CANCEL_TEXT: 'You can cancel for free until 24 hours before pickup. If you cancel inside the last 24 hours, the first day’s rent is kept.',
  },
  es: {
    FAQ_TITLE: 'Preguntas frecuentes',
    MORE_QUESTIONS: '¿Más preguntas?',
    FAQ_DOCUMENTS_TITLE: '¿Qué documentos necesito para alquilar un vehículo?',
    FAQ_DOCUMENTS_TEXT: 'Para alquilar un vehículo, normalmente necesitarás una licencia de conducir válida, una tarjeta de crédito para el pago y el depósito de seguridad, y un comprobante de seguro. Los requisitos adicionales pueden variar según tu ubicación y el tipo de vehículo que estés alquilando.',
    FAQ_SERVICES_TITLE: '¿Ofrecen servicios de entrega y recogida?',
    FAQ_SERVICES_TEXT: '¡Sí, lo hacemos! Ofrecemos cómodos servicios de entrega y recogida en varios lugares, incluidos aeropuertos, hoteles y más. Solo indícanos tu ubicación preferida y nosotros nos encargaremos del resto.',
    FAQ_AGE_TITLE: '¿Existe un requisito de edad para alquilar un vehículo?',
    FAQ_AGE_TEXT: 'Sí, la edad mínima para alquilar un vehículo es de 21 años. Algunas ubicaciones o tipos de vehículos pueden exigir una edad mayor.',
    FAQ_CANCEL_TITLE: '¿Qué sucede si necesito cancelar mi reserva?',
    FAQ_CANCEL_TEXT: 'Puedes cancelar gratis hasta 24 h antes de la recogida. Si cancelas dentro de las últimas 24 h, se conserva el importe del primer día de alquiler.',
  },
})

langHelper.setLanguage(strings)
export { strings }
