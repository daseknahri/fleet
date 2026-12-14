import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'
import env from '@/config/env.config'

const strings = new LocalizedStrings({
  fr: {
    CONGRATULATIONS: 'Félicitation!',
    SUCCESS: 'Votre paiement a été effectué avec succès. Nous vous avons envoyé un e-mail de confirmation.',
    SUCCESS_PAY_LATER: 'Votre réservation a bien été effectuée avec succès. Veuillez confirmer et payer avant la date limite ci-dessous — nous vous avons envoyé un e-mail de confirmation.',
    ERROR: 'Une erreur est survenue ! Veuillez réessayer plus tard',
    STATUS_TITLE: `${env.WEBSITE_NAME} Confirmation de réservation`,
    STATUS_MESSAGE: "Vérifiez votre boîte mail et suivez les étapes décrites dans l'e-mail de confirmation de réservation pour réserver votre voiture.",
    SESSION_ID_MISMATCH: 'ID de session non correspondant. Veuillez réessayer.', SESSION_EXPIRED: 'Votre session de paiement a expiré avant la fin du paiement. Vous n’avez pas été débité — veuillez lancer une nouvelle recherche.', BOOKING_RELEASED: 'Cette réservation a été libérée (la session de paiement s’est terminée sans paiement). Veuillez lancer une nouvelle recherche.', SEARCH_AGAIN: 'Lancer une nouvelle recherche', REFERENCE: 'Référence de réservation', ACTIVATE_ACCOUNT_NOTICE: 'Cette réservation a créé un compte pour vous. Vérifiez vos e-mails pour l’activer — vous pourrez ensuite vous connecter et gérer cette réservation. Si l’e-mail n’est pas arrivé, renvoyez-le ci-dessous.', RESEND_ACTIVATION: 'Renvoyer l’e-mail d’activation', FIND_BOOKING: 'Retrouver votre réservation par référence', INVOICE_VIEW: 'Voir / télécharger la facture (PDF)', INVOICE_PENDING: 'Votre facture sera disponible ici une fois émise.', HOLD_EXPIRES: 'Confirmer et payer avant le',
    CANCELLATION_POLICY: 'Demande d’annulation gratuite jusqu’à 24 h avant la prise en charge (l’agence confirme) — dans les dernières 24 h, le premier jour de location est conservé',
    ALREADY_PAID: 'Déjà payé',
    DEPOSIT_DUE_AT_PICKUP: 'Caution remboursable due à la prise en charge',
    DUE_AT_PICKUP: 'Montant dû à la prise en charge',
    NOTHING_DUE: 'Rien à payer',
    PICKUP_INSTRUCTIONS: "Veuillez apporter avec vous votre pièce d'identité, votre permis de conduire et le chèque de garantie.",

    RENT_PAID: 'Location déjà payée',
    CAUTION_HELD: 'Caution remboursable détenue',
    NEXT_PENDING: 'Prochaine étape : l’agence confirme la disponibilité. Payez avant l’échéance pour garder la voiture.',
  },
  en: {
    CONGRATULATIONS: 'Congratulations!',
    SUCCESS: 'Your payment was successfully done. We sent you a confirmation email.',
    SUCCESS_PAY_LATER: 'Your booking was successfully done. Please confirm and pay before the hold deadline below — we sent you a confirmation email.',
    ERROR: 'Something went wrong! Try again later',
    STATUS_TITLE: `${env.WEBSITE_NAME} Booking Confirmation`,
    STATUS_MESSAGE: 'Check your mailbox and follow the steps described in the booking confirmation email to book your car.',
    SESSION_ID_MISMATCH: 'Session ID mismatch. Please try again.', SESSION_EXPIRED: 'Your payment session expired before the payment finished. You have not been charged — please start a new search.', BOOKING_RELEASED: 'This booking was released (the payment session ended without a payment). Please start a new search.', SEARCH_AGAIN: 'Start a new search', REFERENCE: 'Booking reference', ACTIVATE_ACCOUNT_NOTICE: 'This booking created an account for you. Check your email to activate it — then you can sign in and manage this booking. If the email did not arrive, resend it below.', RESEND_ACTIVATION: 'Resend activation email', FIND_BOOKING: 'Find your booking by reference', INVOICE_VIEW: 'View / download invoice (PDF)', INVOICE_PENDING: 'Your invoice will be available here once it is issued.', HOLD_EXPIRES: 'Confirm and pay before',
    CANCELLATION_POLICY: 'Free cancellation request until 24h before pickup (agency confirms) — inside 24h, the first day’s rent is kept',
    ALREADY_PAID: 'Already paid',
    DEPOSIT_DUE_AT_PICKUP: 'Refundable deposit due at pickup',
    DUE_AT_PICKUP: 'Due at pickup',
    NOTHING_DUE: 'Nothing due',
    PICKUP_INSTRUCTIONS: "Please bring your ID, driver's license and warranty check with you.",

    RENT_PAID: 'Rent already paid',
    CAUTION_HELD: 'Refundable deposit held',
    NEXT_PENDING: 'Next step: the agency confirms availability. Pay by the deadline to keep the car.',
  },
  ar: {
    CONGRATULATIONS: 'تهانينا!',
    SUCCESS: 'تم الدفع بنجاح. لقد أرسلنا إليك بريداً إلكترونياً للتأكيد.',
    SUCCESS_PAY_LATER: 'تم حجزك بنجاح. يرجى التأكيد والدفع قبل الموعد النهائي أدناه — أرسلنا إليك رسالة تأكيد.',
    ERROR: 'حدث خطأ ما! حاول مرة أخرى لاحقاً',
    STATUS_TITLE: `${env.WEBSITE_NAME} تأكيد الحجز`,
    STATUS_MESSAGE: 'تحقق من صندوق بريدك واتبع الخطوات الموضحة في بريد تأكيد الحجز لحجز سيارتك.',
    SESSION_ID_MISMATCH: 'معرف الجلسة غير متطابق. يرجى المحاولة مرة أخرى.', SESSION_EXPIRED: 'انتهت صلاحية جلسة الدفع قبل إتمام الدفع. لم يتم خصم أي مبلغ منك — يرجى بدء بحث جديد.', BOOKING_RELEASED: 'تم تحرير هذا الحجز (انتهت جلسة الدفع دون دفع). يرجى بدء بحث جديد.', SEARCH_AGAIN: 'بدء بحث جديد',
     REFERENCE: 'مرجع الحجز', ACTIVATE_ACCOUNT_NOTICE: 'أنشأ هذا الحجز حسابًا لك. تحقق من بريدك الإلكتروني لتفعيله — بعدها يمكنك تسجيل الدخول وإدارة هذا الحجز. إذا لم يصلك البريد، أعد إرساله أدناه.', RESEND_ACTIVATION: 'إعادة إرسال بريد التفعيل', FIND_BOOKING: 'ابحث عن حجزك بالمرجع', INVOICE_VIEW: 'عرض / تنزيل الفاتورة (PDF)', INVOICE_PENDING: 'ستكون فاتورتك متاحة هنا بمجرد إصدارها.', HOLD_EXPIRES: 'أكّد وادفع قبل',
    CANCELLATION_POLICY: 'طلب إلغاء مجاني حتى 24 ساعة قبل الاستلام (تؤكده الوكالة) — وفي آخر 24 ساعة يُحتفظ بأجرة اليوم الأول',
    ALREADY_PAID: 'المدفوع',
    DEPOSIT_DUE_AT_PICKUP: 'التأمين المستحق عند الاستلام',
    DUE_AT_PICKUP: 'المبلغ المستحق عند الاستلام',
    NOTHING_DUE: 'لا شيء مستحق',
    PICKUP_INSTRUCTIONS: 'يرجى إحضار بطاقة هويتك ورخصة القيادة وشيك الضمان معك.',

    RENT_PAID: 'الإيجار المدفوع',
    CAUTION_HELD: 'التأمين المسترد المحتجز',
    NEXT_PENDING: 'الخطوة التالية: تؤكد الوكالة التوفر. ادفع قبل الأجل للاحتفاظ بالسيارة.',
  },
  es: {
    CONGRATULATIONS: '¡Felicitaciones!',
    SUCCESS: 'Tu pago se realizó con éxito. Te hemos enviado un correo de confirmación.',
    SUCCESS_PAY_LATER: 'Su reserva se ha realizado con éxito. Confirme y pague antes de la fecha límite siguiente: le hemos enviado un correo de confirmación.',
    ERROR: '¡Algo salió mal! Inténtelo nuevamente más tarde',
    STATUS_TITLE: `${env.WEBSITE_NAME} Confirmación de reserva`,
    STATUS_MESSAGE: 'Revise su buzón de correo y siga los pasos descritos en el correo electrónico de confirmación de reserva para reservar su vehículo.',
    SESSION_ID_MISMATCH: 'ID de sesión no coincide. Por favor, inténtelo de nuevo.', SESSION_EXPIRED: 'Su sesión de pago caducó antes de terminar el pago. No se le ha cobrado nada; inicie una nueva búsqueda.', BOOKING_RELEASED: 'Esta reserva se liberó (la sesión de pago terminó sin pago). Inicie una nueva búsqueda.', SEARCH_AGAIN: 'Iniciar una nueva búsqueda', REFERENCE: 'Referencia de reserva', ACTIVATE_ACCOUNT_NOTICE: 'Esta reserva creó una cuenta para usted. Revise su correo para activarla; después podrá iniciar sesión y gestionar esta reserva. Si no llegó el correo, reenvíelo abajo.', RESEND_ACTIVATION: 'Reenviar el correo de activación', FIND_BOOKING: 'Buscar su reserva por referencia', INVOICE_VIEW: 'Ver / descargar la factura (PDF)', INVOICE_PENDING: 'Su factura estará disponible aquí una vez emitida.', HOLD_EXPIRES: 'Confirme y pague antes del',
    CANCELLATION_POLICY: 'Solicitud de cancelación gratuita hasta 24 h antes de la recogida (la agencia confirma): dentro de las 24 h se conserva el primer día',
    ALREADY_PAID: 'Ya pagado',
    DEPOSIT_DUE_AT_PICKUP: 'Fianza reembolsable a pagar al recoger',
    DUE_AT_PICKUP: 'Importe a pagar al recoger',
    NOTHING_DUE: 'Nada pendiente',
    PICKUP_INSTRUCTIONS: 'Por favor, traiga su identificación, licencia de conducir y el cheque de garantía.',

    RENT_PAID: 'Alquiler ya pagado',
    CAUTION_HELD: 'Fianza reembolsable retenida',
    NEXT_PENDING: 'Siguiente paso: la agencia confirma la disponibilidad. Pague antes del plazo para conservar el coche.',
  },
})

langHelper.setLanguage(strings)
export { strings }
