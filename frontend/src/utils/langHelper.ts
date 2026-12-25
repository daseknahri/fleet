import LocalizedStrings from 'localized-strings'
import env from '@/config/env.config'
import * as UserService from '@/services/UserService'

/**
 * Get current language.
 *
 * @returns {string}
 */
export const getLanguage = () => {
  let language = UserService.getQueryLanguage() ?? ''

  if (language === '' || !env.LANGUAGES.includes(language)) {
    language = UserService.getLanguage()
  }
  if (!env.LANGUAGES.includes(language)) {
    language = env.LANGUAGES.includes(env.DEFAULT_LANGUAGE)
      ? env.DEFAULT_LANGUAGE
      : (env.LANGUAGES[0] || env.DEFAULT_LANGUAGE)
  }

  return language
}

/**
 * Set LocalizedStrings language.
 *
 * @param {LocalizedStrings} strings
 * @param {?string} [language]
 */
export const setLanguage = (strings: LocalizedStrings, language?: string) => {
  const lang = language || getLanguage()
  strings.setLanguage(lang)
}
