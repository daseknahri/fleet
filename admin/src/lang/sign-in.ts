import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    SIGN_IN_HEADING: 'Connexion',
    SIGN_IN: 'Se connecter',
    ERROR_IN_SIGN_IN: 'E-mail ou mot de passe incorrect.',
    IS_BLACKLISTED: 'Votre compte est suspendu.',
    ERROR_OFFLINE: 'Pas de connexion. Vérifiez votre réseau puis réessayez.',
    ERROR_TRY_LATER: 'Service momentanément indisponible. Réessayez dans quelques minutes.',
    ERROR_MUST_CHANGE: 'Vous devez changer votre mot de passe avant de continuer.',
    RESET_PASSWORD: 'Mot de passe oublié ?',
    STAY_CONNECTED: 'Rester connecté',
  },
  en: {
    SIGN_IN_HEADING: 'Sign in',
    SIGN_IN: 'Sign in',
    ERROR_IN_SIGN_IN: 'Incorrect email or password.',
    IS_BLACKLISTED: 'Your account is suspended.',
    ERROR_OFFLINE: 'No connection. Check your network and try again.',
    ERROR_TRY_LATER: 'Service temporarily unavailable. Try again in a few minutes.',
    ERROR_MUST_CHANGE: 'You must change your password before continuing.',
    RESET_PASSWORD: 'Forgot password?',
    STAY_CONNECTED: 'Stay connected',
  },
  ar: {
    SIGN_IN_HEADING: 'تسجيل الدخول',
    SIGN_IN: 'تسجيل الدخول',
    ERROR_IN_SIGN_IN: 'بريد إلكتروني أو كلمة مرور غير صحيحة.',
    IS_BLACKLISTED: 'حسابك موقوف.',
    ERROR_OFFLINE: 'لا يوجد اتصال. تحقق من الشبكة ثم حاول مرة أخرى.',
    ERROR_TRY_LATER: 'الخدمة غير متاحة مؤقتا. حاول مرة أخرى بعد بضع دقائق.',
    ERROR_MUST_CHANGE: 'يجب تغيير كلمة المرور قبل المتابعة.',
    RESET_PASSWORD: 'هل نسيت كلمة المرور؟',
    STAY_CONNECTED: 'البقاء متصلاً',
  },
  es: {
    SIGN_IN_HEADING: 'Iniciar sesión',
    SIGN_IN: 'Iniciar sesión',
    ERROR_IN_SIGN_IN: 'Correo electrónico o contraseña incorrectos.',
    IS_BLACKLISTED: 'Tu cuenta está suspendida.',
    ERROR_OFFLINE: 'Sin conexión. Comprueba tu red e inténtalo de nuevo.',
    ERROR_TRY_LATER: 'Servicio no disponible temporalmente. Inténtalo en unos minutos.',
    ERROR_MUST_CHANGE: 'Debes cambiar tu contraseña antes de continuar.',
    RESET_PASSWORD: '¿Olvidaste tu contraseña?',
    STAY_CONNECTED: 'Mantenerse conectado',
  },
})

langHelper.setLanguage(strings)
export { strings }
