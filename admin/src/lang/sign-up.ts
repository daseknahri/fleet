import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SIGN_UP_HEADING: 'Inscription',
    TOS_SIGN_UP: "J'ai lu et j'accepte les conditions générales d'utilisation.",
    SIGN_UP: "S'inscrire",
    RECAPTCHA_ERROR: 'Veuillez remplir le captcha pour continuer.',
    SIGN_UP_ERROR: "Une erreur s'est produite lors de l'inscription.",
    SIGN_UP_OFFLINE: 'Pas de connexion. Vérifiez votre réseau puis réessayez.',
    SIGN_UP_TRY_LATER: 'Service momentanément indisponible. Réessayez dans quelques minutes.',
    SIGN_UP_CHECK_EMAIL: "Vérifiez votre e-mail, ou connectez-vous si vous avez déjà un compte.",
  },
  en: {
    SIGN_UP_HEADING: 'Sign up',
    TOS_SIGN_UP: 'I read and agree with the Terms of Use.',
    SIGN_UP: 'Sign up',
    RECAPTCHA_ERROR: 'Fill out the captcha to continue.',
    SIGN_UP_ERROR: 'An error occurred during sign up.',
    SIGN_UP_OFFLINE: 'No connection. Check your network and try again.',
    SIGN_UP_TRY_LATER: 'Service temporarily unavailable. Try again in a few minutes.',
    SIGN_UP_CHECK_EMAIL: 'Check your email, or sign in if you already have an account.',
  },
  ar: {
    SIGN_UP_HEADING: 'إنشاء حساب',
    TOS_SIGN_UP: 'لقد قرأت وأوافق على شروط الاستخدام.',
    SIGN_UP: 'إنشاء حساب',
    RECAPTCHA_ERROR: 'يرجى إكمال اختبار التحقق للمتابعة.',
    SIGN_UP_ERROR: 'حدث خطأ أثناء إنشاء الحساب.',
    SIGN_UP_OFFLINE: 'لا يوجد اتصال. تحقق من الشبكة ثم حاول مرة أخرى.',
    SIGN_UP_TRY_LATER: 'الخدمة غير متاحة مؤقتا. حاول مرة أخرى بعد بضع دقائق.',
    SIGN_UP_CHECK_EMAIL: 'تحقق من بريدك الإلكتروني، أو سجل الدخول إذا كان لديك حساب بالفعل.',
  },
  es: {
    SIGN_UP_HEADING: 'Registrarse',
    TOS_SIGN_UP: 'He leído y acepto los Términos de uso.',
    SIGN_UP: 'Registrarse',
    RECAPTCHA_ERROR: 'Complete el captcha para continuar.',
    SIGN_UP_ERROR: 'Se produjo un error durante el registro.',
    SIGN_UP_OFFLINE: 'Sin conexión. Comprueba tu red e inténtalo de nuevo.',
    SIGN_UP_TRY_LATER: 'Servicio no disponible temporalmente. Inténtalo en unos minutos.',
    SIGN_UP_CHECK_EMAIL: 'Revisa tu correo, o inicia sesión si ya tienes una cuenta.',
  },
})

langHelper.setLanguage(strings)
export { strings }
