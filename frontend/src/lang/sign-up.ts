import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SIGN_UP_HEADING: 'Inscription',
    SIGN_UP: "S'inscrire",
    SIGN_UP_ERROR: "Une erreur s'est produite lors de l'inscription.",
    SIGN_UP_OFFLINE: 'Pas de connexion. Vérifiez votre réseau puis réessayez.',
    SIGN_UP_TRY_LATER: 'Service momentanément indisponible. Réessayez dans quelques minutes.',
    SIGN_UP_CHECK_EMAIL: "Vérifiez votre e-mail, ou connectez-vous si vous avez déjà un compte.",
    SIGN_UP_SUCCESS_HEADING: 'Inscription réussie',
    SIGN_UP_SUCCESS_MESSAGE: "Un e-mail d'activation a été envoyé si cette adresse n'est pas déjà enregistrée. Si vous avez déjà un compte, veuillez vous connecter.",
  },
  ar: { SIGN_UP_HEADING: 'إنشاء حساب', SIGN_UP: 'تسجيل', SIGN_UP_ERROR: 'حدث خطأ أثناء إنشاء الحساب.', SIGN_UP_SUCCESS_HEADING: 'تم إنشاء الحساب بنجاح', SIGN_UP_SUCCESS_MESSAGE: 'تم إرسال بريد تفعيل إذا لم يكن هذا العنوان مسجلاً من قبل. إذا كان لديك حساب بالفعل، يرجى تسجيل الدخول.', SIGN_UP_OFFLINE: 'لا يوجد اتصال. تحقق من الشبكة ثم حاول مرة أخرى.', SIGN_UP_TRY_LATER: 'الخدمة غير متاحة مؤقتا. حاول مرة أخرى بعد بضع دقائق.', SIGN_UP_CHECK_EMAIL: 'تحقق من بريدك الإلكتروني، أو سجل الدخول إذا كان لديك حساب بالفعل.' },
  en: {
    SIGN_UP_HEADING: 'Register',
    SIGN_UP: 'Register',
    SIGN_UP_ERROR: 'An error occurred during sign up.',
    SIGN_UP_OFFLINE: 'No connection. Check your network and try again.',
    SIGN_UP_TRY_LATER: 'Service temporarily unavailable. Try again in a few minutes.',
    SIGN_UP_CHECK_EMAIL: 'Check your email, or sign in if you already have an account.',
    SIGN_UP_SUCCESS_HEADING: 'Registration Successful',
    SIGN_UP_SUCCESS_MESSAGE: 'An activation email has been sent if this address is not already registered. If you already have an account, please sign in.',
  },
  es: {
    SIGN_UP_HEADING: 'Regístrate',
    SIGN_UP: 'Regístrate',
    SIGN_UP_ERROR: 'Se produjo un error durante el registro.',
    SIGN_UP_OFFLINE: 'Sin conexión. Comprueba tu red e inténtalo de nuevo.',
    SIGN_UP_TRY_LATER: 'Servicio no disponible temporalmente. Inténtalo en unos minutos.',
    SIGN_UP_CHECK_EMAIL: 'Revisa tu correo, o inicia sesión si ya tienes una cuenta.',
    SIGN_UP_SUCCESS_HEADING: 'Registro exitoso',
    SIGN_UP_SUCCESS_MESSAGE: 'Se ha enviado un correo electrónico de activación si esta dirección no está registrada. Si ya tiene una cuenta, inicie sesión.',
  },
})

langHelper.setLanguage(strings)
export { strings }
