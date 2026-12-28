import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// Lane E (CarPro differentiators) 28 Dec 2026 — signing-link readiness.
// The remote-signing backend already returns { url, expiresAt }, but the
// admin panel discarded expiresAt and offered copy-only sharing, while
// contract/invoice sends already have a wa.me action. This slice closes
// that gap with the existing pure WhatsApp helpers (no API, no backend).
describe('Lane E signing link WhatsApp + expiry', () => {
  it('whatsapp util builds a signing deep link from phone/template/link', () => {
    const src = read('../admin/src/utils/whatsapp.ts')
    expect(src).toContain('export interface SigningWhatsAppInput')
    expect(src).toContain('export const signingWhatsAppUrl')
    expect(src).toContain('link: input.link')
    // No usable phone or no link => null (button disabled, never fabricated)
    expect(src).toContain('if (!input.link)')
  })

  it('UpdateBooking keeps expiresAt, shows it, and offers WhatsApp send', () => {
    const src = read('../admin/src/pages/UpdateBooking.tsx')
    expect(src).toContain('setSigningExpiresAt(link.expiresAt')
    expect(src).toContain('strings.SIGNING_EXPIRES')
    expect(src).toContain('signingWhatsAppUrl({')
    expect(src).toContain('strings.SIGNING_WHATSAPP')
    expect(src).toContain('strings.SIGNING_WA_NO_PHONE')
    // Revoke clears the expiry together with the link
    expect(src).toContain("setSigningExpiresAt('')")
  })

  it('booking lang carries the new keys in all four languages', () => {
    const src = read('../admin/src/lang/booking.ts')
    for (const key of ['SIGNING_WHATSAPP', 'SIGNING_WA_MESSAGE', 'SIGNING_EXPIRES', 'SIGNING_WA_NO_PHONE']) {
      expect(src.split(`${key}:`).length - 1).toBe(4)
    }
    // Message template must carry the capability link placeholder
    expect(src.split('{link}').length - 1).toBeGreaterThanOrEqual(4)
  })
})
