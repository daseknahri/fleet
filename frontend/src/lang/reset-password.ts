import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    RESET_PASSWORD_HEADING: 'Réinitialisation du mot de passe',
    RESET_PASSWORD: 'Veuillez saisir votre adresse e-mail afin de vous envoyer un e-mail pour réinitialiser votre mot de passe.',
    RESET: 'Réinitialiser',
    EMAIL_SENT: 'Si un compte existe pour cette adresse e-mail, les instructions de réinitialisation seront envoyées.',
    MAIL_UNAVAILABLE: 'La réinitialisation du mot de passe par e-mail n\'est pas encore disponible : l\'envoi d\'e-mails n\'est pas configuré sur ce déploiement. Aucun e-mail n\'a été envoyé. Veuillez contacter l\'agence ou l\'administrateur pour réinitialiser votre mot de passe.',
  },
  en: {
    RESET_PASSWORD_HEADING: 'Password Reset',
    RESET_PASSWORD: 'Please enter your email address so we can send you an email to reset your password.',
    RESET: 'Reset',
    EMAIL_SENT: 'If an account exists for this email address, password reset instructions will be sent.',
    MAIL_UNAVAILABLE: 'Email password reset is not available yet: outgoing email is not configured on this deployment. No reset email was sent. Please contact the agency or administrator to reset your password.',
  },
  ar: {
    RESET_PASSWORD_HEADING: 'إعادة تعيين كلمة المرور',
    RESET_PASSWORD: 'يرجى إدخال عنوان بريدك الإلكتروني حتى نتمكن من إرسال بريد إلكتروني إليك لإعادة تعيين كلمة المرور الخاصة بك.',
    RESET: 'إعادة تعيين',
    EMAIL_SENT: 'إذا كان هناك حساب مرتبط بهذا البريد الإلكتروني، فسيتم إرسال تعليمات إعادة التعيين.',
    MAIL_UNAVAILABLE: 'إعادة تعيين كلمة المرور عبر البريد الإلكتروني غير متاحة بعد: لم يتم إعداد إرسال البريد الإلكتروني في هذا النشر. لم يتم إرسال أي بريد إلكتروني. يرجى الاتصال بالوكالة أو المسؤول لإعادة تعيين كلمة المرور.',
  },
  es: {
    RESET_PASSWORD_HEADING: 'Restablecer contraseña',
    RESET_PASSWORD: 'Ingrese su dirección de correo electrónico para que podamos enviarle un correo electrónico para restablecer su contraseña.',
    RESET: 'Restablecer',
    EMAIL_SENT: 'Si existe una cuenta con esta dirección de correo electrónico, se enviarán instrucciones para restablecer la contraseña.',
    MAIL_UNAVAILABLE: 'El restablecimiento de contraseña por correo electrónico aún no está disponible: el envío de correo no está configurado en este despliegue. No se envió ningún correo. Contacte con la agencia o el administrador para restablecer su contraseña.',
  },
})

langHelper.setLanguage(strings)
export { strings }
