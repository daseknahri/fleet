// R16 P2-7 — normalise an agency WhatsApp number to E.164-ish
// international form at save time. wa.me links require the full
// international digits (no leading 0, no punctuation): a locally
// formatted number (06...) silently produced a broken proof link
// while the feature read as enabled. Accepted inputs:
//   +212 6 12 34 56 78 / 00212612345678 / 212612345678  -> +212612345678
//   0612345678 (Moroccan local, 10 digits starting 0)   -> +212612345678
// Anything else (too short/long, letters, a bare local number that is
// not the Moroccan shape) is refused so the agency fixes it at save
// time instead of the customer discovering a dead link.
import { normalizeDigits } from './digits'

export const normalizeWhatsAppNumber = (raw: unknown): { ok: true, value: string } | { ok: false } => {
  // E2E-B: Arabic-Indic/fullwidth digits normalise to the ASCII
  // E.164 form that is stored and used in wa.me links.
  const trimmed = normalizeDigits(String(raw || '').trim())
  if (!trimmed) {
    return { ok: true, value: '' }
  }
  if (!/^\+?[0-9][0-9 .()-]*$/.test(trimmed)) {
    return { ok: false }
  }
  let digits = trimmed.replace(/[^0-9]/g, '')
  if (trimmed.startsWith('+')) {
    // already international
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2)
  } else if (/^0[0-9]{9}$/.test(digits)) {
    // Moroccan local format: drop the trunk 0, add the country code.
    digits = `212${digits.slice(1)}`
  }
  // E.164: country code (never 0) + subscriber, 8-15 digits total.
  if (!/^[1-9][0-9]{7,14}$/.test(digits)) {
    return { ok: false }
  }
  return { ok: true, value: `+${digits}` }
}

// Opfix27 B - WhatsApp twin of phoneChangeAllowed (clientAttention):
// a new/changed WhatsApp number must normalise, but an unchanged
// already-saved unusable value stays allowed so the record remains
// editable. Empty/absent is always allowed here.
export const whatsappChangeAllowed = (
  next?: string | null,
  existing?: string | null,
): boolean => {
  if (next === undefined || next === null || !next.trim()) {
    return true
  }
  return normalizeWhatsAppNumber(next).ok || next.trim() === existing?.trim()
}
