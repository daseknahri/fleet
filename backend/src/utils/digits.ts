/**
 * E2E lane B (25 Dec 2026) — Arabic-Indic (U+0660-U+0669), Extended
 * Arabic-Indic (U+06F0-U+06F9) and fullwidth (U+FF10-U+FF19) digits
 * typed/pasted by a Moroccan operator are the same digits as ASCII.
 * Normalise them ONLY where the value is then stored/compared in
 * ASCII form (WhatsApp E.164, import numbers, search keywords) —
 * never as a display rewrite of free text.
 */
export const normalizeDigits = (value: string): string => value.replace(
  /[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g,
  (ch) => {
    const code = ch.codePointAt(0) as number
    const base = code >= 0xFF10 ? 0xFF10 : code >= 0x06F0 ? 0x06F0 : 0x0660
    return String(code - base)
  },
)
