/**
 * Language persistence (opfix26-d, 25 Dec 2026).
 *
 * One pure rule for both apps, testable without a browser:
 * - The operator's language choice is persisted on THIS device
 *   immediately (the `bc-*-language` key, plus the signed-in user
 *   snapshot when one exists), so it survives reload and sign-out
 *   even when the account sync request fails. Server sync stays
 *   best-effort in UserService.updateLanguage.
 * - Reading never throws: a corrupted user snapshot, an unknown
 *   stored code, or empty storage all fall back cleanly instead of
 *   breaking language init for every page.
 * - Only codes the app actually ships are honoured; anything else
 *   falls through to the next source, then the default.
 */

export interface LanguageStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

const storedUserLanguage = (storage: LanguageStorage, userKey: string): string | null => {
  try {
    const raw = storage.getItem(userKey)
    if (!raw) {
      return null
    }
    const user = JSON.parse(raw) as { language?: unknown } | null
    return user && typeof user.language === 'string' ? user.language : null
  } catch {
    return null
  }
}

export const resolveStoredLanguage = (
  storage: LanguageStorage,
  userKey: string,
  languageKey: string,
  languages: string[],
  defaultLanguage: string,
): string => {
  const candidates = [storedUserLanguage(storage, userKey), storage.getItem(languageKey)]
  for (const candidate of candidates) {
    if (candidate && languages.includes(candidate)) {
      return candidate
    }
  }
  return languages.includes(defaultLanguage) ? defaultLanguage : (languages[0] || defaultLanguage)
}

export const persistLanguageChoice = (
  storage: LanguageStorage,
  userKey: string,
  languageKey: string,
  language: string,
): void => {
  storage.setItem(languageKey, language)
  try {
    const raw = storage.getItem(userKey)
    if (!raw) {
      return
    }
    const user = JSON.parse(raw) as Record<string, unknown> | null
    if (user && typeof user === 'object') {
      user.language = language
      storage.setItem(userKey, JSON.stringify(user))
    }
  } catch {
    // Corrupted snapshot: the language key above already persisted
    // the choice; never throw into the language menu handler.
  }
}
