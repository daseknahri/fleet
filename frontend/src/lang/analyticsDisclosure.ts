import type { AnalyticsConfig } from '@/config/analytics'

/**
 * R33 (gap-hunt #3) — analytics disclosure paragraph, generated
 * from the SAME resolved config that loads the trackers
 * (config/analytics.ts), in the four storefront languages.
 *
 * The privacy and cookie pages used to hardcode "we use Histats"
 * while Google Analytics was env-gated and undisclosed: on a
 * client copy with analytics off (or GA on) the legal pages lied.
 * Every variant below names exactly the providers that will load
 * on this build — none, Histats only, Google Analytics only, or
 * both — and nothing else.
 */

export type DisclosureLanguage = 'fr' | 'ar' | 'en' | 'es'

const joinProviders = (lang: DisclosureLanguage, providers: string[]): string => {
  if (providers.length <= 1) {
    return providers[0] || ''
  }
  const and = { fr: ' et ', ar: ' و', en: ' and ', es: ' y ' }[lang]
  return providers.join(and)
}

const SENTENCES: Record<DisclosureLanguage, {
  none: string
  measured: (providers: string) => string
  sharingNone: string
  sharing: (providers: string) => string
  cookieNone: string
  cookie: (providers: string) => string
}> = {
  fr: {
    none: 'Aucun outil de mesure d\'audience tiers n\'est actif sur ce site.',
    measured: (p) => `Mesure d'audience du site public par ${p} (cookies, adresse IP, navigateur, pages consultées, site référent) pour des statistiques de visite.`,
    sharingNone: '',
    sharing: (p) => `, mesure d'audience ${p} sur le site public`,
    cookieNone: 'Aucun cookie de mesure d\'audience tiers n\'est déposé sur le site public.',
    cookie: (p) => `Sur le site public, nous utilisons ${p} pour la mesure d'audience (cookies de performance : visites, pages consultées, navigateur, site référent).`,
  },
  ar: {
    none: 'لا توجد أداة قياس جمهور من طرف ثالث مفعّلة على هذا الموقع.',
    measured: (p) => `قياس جمهور الموقع العمومي عبر ${p} (كوكيز، عنوان IP، المتصفح، الصفحات المزارة، الموقع المُحيل) لإحصائيات الزيارة.`,
    sharingNone: '',
    sharing: (p) => `، قياس الجمهور ${p} على الموقع العمومي`,
    cookieNone: 'لا توضع أي كوكيز قياس جمهور من طرف ثالث على الموقع العمومي.',
    cookie: (p) => `على الموقع العمومي نستعمل ${p} لقياس الجمهور (كوكيز الأداء: الزيارات، الصفحات المزارة، المتصفح، الموقع المُحيل).`,
  },
  en: {
    none: 'No third-party audience-measurement tool is active on this website.',
    measured: (p) => `Audience measurement on the public website by ${p} (cookies, IP address, browser, pages viewed, referring site) for visit statistics.`,
    sharingNone: '',
    sharing: (p) => `, ${p} audience measurement on the public website`,
    cookieNone: 'No third-party audience-measurement cookies are set on the public website.',
    cookie: (p) => `On the public website we use ${p} for audience measurement (performance cookies: visits, pages viewed, browser, referring site).`,
  },
  es: {
    none: 'Ninguna herramienta de medición de audiencia de terceros está activa en este sitio.',
    measured: (p) => `Medición de audiencia del sitio público con ${p} (cookies, dirección IP, navegador, páginas visitadas, sitio de referencia) para estadísticas de visitas.`,
    sharingNone: '',
    sharing: (p) => `, medición de audiencia ${p} en el sitio público`,
    cookieNone: 'No se instalan cookies de medición de audiencia de terceros en el sitio público.',
    cookie: (p) => `En el sitio público utilizamos ${p} para la medición de audiencia (cookies de rendimiento: visitas, páginas visitadas, navegador, sitio de referencia).`,
  },
}

/** Privacy §2 sentence: what is measured, by whom — or that nothing is. */
export const analyticsPrivacySentence = (lang: DisclosureLanguage, config: AnalyticsConfig): string => {
  const s = SENTENCES[lang]
  return config.providers.length === 0 ? s.none : s.measured(joinProviders(lang, config.providers))
}

/** Privacy §4 fragment appended inside the providers parenthesis ('' when none). */
export const analyticsSharingFragment = (lang: DisclosureLanguage, config: AnalyticsConfig): string => {
  const s = SENTENCES[lang]
  return config.providers.length === 0 ? s.sharingNone : s.sharing(joinProviders(lang, config.providers))
}

/** Cookie-policy §5 sentence. */
export const analyticsCookieSentence = (lang: DisclosureLanguage, config: AnalyticsConfig): string => {
  const s = SENTENCES[lang]
  return config.providers.length === 0 ? s.cookieNone : s.cookie(joinProviders(lang, config.providers))
}
