/**
 * R27 (gap-hunt #3/#4) - one shared email-HTML escape + localized
 * shell. Approval mail already escaped its body
 * (escapeApprovalNotificationHtml, now an alias of escapeHtml);
 * every other fan-out interpolated client/staff-controlled strings
 * (full name, car name, charge reason, reminder note, booking
 * message) raw into `html:` bodies, so a client named with an
 * anchor/img payload landed as live HTML in staff/client inboxes
 * from the agency's own SMTP identity. Plain-text subject/body and
 * in-app/push text stay unescaped; only the HTML leg escapes.
 *
 * The shell replaces the hardcoded English `Hello X, ... Regards`
 * wrapper with the recipient/template language (fr/ar/en/es),
 * `dir`/`lang` on the paragraph (Arabic renders RTL), and escaped
 * name/body/note. Greeting/sign-off wording mirrors backend/src/lang
 * HELLO/REGARDS without the website-name line; Arabic wording joins
 * the native-Arabic check already owed.
 */

export type EmailLocale = 'en' | 'fr' | 'ar' | 'es'

export const normaliseEmailLocale = (language?: string | null): EmailLocale => {
  if (language === 'fr' || language === 'ar' || language === 'es') {
    return language
  }
  return 'en'
}

/** Escape a value for interpolation into email HTML (text or attribute). */
export const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

/** Escape plain text, keeping its line breaks as <br>. */
export const escapeHtmlWithBreaks = (value: unknown): string => escapeHtml(value)
  .replace(/(?:\r\n|\r|\n)/g, '<br>')

/** dir/lang attributes for a mail paragraph in this language. */
export const emailParagraphAttrs = (language?: string | null): string => {
  const locale = normaliseEmailLocale(language)
  return `dir="${locale === 'ar' ? 'rtl' : 'ltr'}" lang="${locale}"`
}

const SHELL: Record<EmailLocale, { greeting: string, signOff: string }> = {
  en: { greeting: 'Hello', signOff: 'Regards' },
  fr: { greeting: 'Bonjour', signOff: 'Cordialement' },
  ar: { greeting: 'مرحباً', signOff: 'مع أطيب التحيات' },
  es: { greeting: 'Hola', signOff: 'Atentamente' },
}

/**
 * Localized greeting/body/sign-off shell. `body` and `note` are
 * plain text (template output, reminder note): escaped here, never
 * trusted as markup. Callers with their own i18n greeting/sign-off
 * keep it and use escapeHtml + emailParagraphAttrs directly.
 */
export const emailShell = (opts: {
  language?: string | null
  name?: string | null
  body: string
  note?: string | null
}): string => {
  const locale = normaliseEmailLocale(opts.language)
  const { greeting, signOff } = SHELL[locale]
  const name = String(opts.name ?? '').trim()
  const head = name ? `${greeting} ${escapeHtml(name)},` : `${greeting},`
  const note = opts.note ? `<br><br>${escapeHtmlWithBreaks(opts.note)}` : ''
  return `<p ${emailParagraphAttrs(locale)}>${head}<br><br>${escapeHtmlWithBreaks(opts.body)}${note}<br><br>${signOff}<br></p>`
}
