import { I18n } from 'i18n-js'
import { en } from './en'
import { fr } from './fr'
import { es } from './es'
import { ar } from './ar'

// R32 (gap-hunt #1): the shared instance is ONLY the translation store.
// Its locale is set once here and never mutated again: the old shape
// assigned `i18n.locale = recipient.language` before building a mail,
// so two concurrent mails (ar + fr) raced each other's greeting, and
// the last recipient's language leaked into every later API error.
// Every call site now passes its locale explicitly via tFor /
// tDefault / tForRequest (utils/apiError).
const i18n = new I18n({ en, fr, es, ar })
i18n.enableFallback = true

export type SupportedLanguage = 'en' | 'fr' | 'ar' | 'es'

const SUPPORTED: SupportedLanguage[] = ['en', 'fr', 'ar', 'es']

/** Normalise a stored/requested language to a supported code. */
export const normalizeLanguage = (value: unknown): SupportedLanguage | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const code = value.trim().toLowerCase().slice(0, 2) as SupportedLanguage
  return SUPPORTED.includes(code) ? code : undefined
}

/** Agency default language (BC_DEFAULT_LANGUAGE, fr when unset). */
export const defaultLanguage = (): SupportedLanguage => (
  normalizeLanguage(process.env.BC_DEFAULT_LANGUAGE) || 'fr'
)

i18n.locale = defaultLanguage()

/**
 * Translate `key` in `language` (the recipient's / client's stored
 * language), falling back to the agency default when unset or
 * unsupported. Never reads or writes the shared locale, so concurrent
 * calls in different languages cannot race.
 */
export const tFor = (
  language: string | null | undefined,
  key: string,
  options?: Record<string, unknown>,
): string => i18n.t(key, { ...options, locale: normalizeLanguage(language) || defaultLanguage() })

/** Translate in the agency default language (server log lines). */
export const tDefault = (key: string): string => tFor(undefined, key)

export default i18n
