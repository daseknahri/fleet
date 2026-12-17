import { contactMailGate } from '../src/utils/commercial'

/**
 * Launch-tomorrow P1 (17 Dec 2026): the public contact/newsletter
 * forms must not report success when the message cannot reach a
 * human (placeholder contact inbox and/or catcher-only SMTP).
 */
const realSmtp = {
  host: 'smtp-relay.example-provider.com',
  port: 587,
  user: 'smtp-login',
  pass: 'smtp-key',
  from: 'no-reply@agency.ma',
  declaredMode: 'real',
}

describe('contactMailGate', () => {
  it('blocks a placeholder .local contact inbox even with real SMTP', () => {
    expect(contactMailGate({ contactEmail: 'info@fleetrent.local', smtp: realSmtp }))
      .toEqual({ ok: false, reason: 'contact-email-undeliverable' })
  })

  it('blocks an empty contact inbox', () => {
    expect(contactMailGate({ contactEmail: '', smtp: realSmtp }).ok).toBe(false)
  })

  it('blocks catcher-only SMTP even with a real inbox', () => {
    expect(contactMailGate({
      contactEmail: 'contact@agency.ma',
      smtp: { ...realSmtp, host: 'mailpit', declaredMode: 'catcher' },
    })).toEqual({ ok: false, reason: 'smtp-not-delivering' })
  })

  it('blocks real mode with incomplete credentials', () => {
    expect(contactMailGate({
      contactEmail: 'contact@agency.ma',
      smtp: { ...realSmtp, pass: '' },
    }).ok).toBe(false)
  })

  it('is a no-op outside production (mailpit dev / mocked Jest mailer)', () => {
    expect(contactMailGate({
      contactEmail: 'info@fleetrent.local',
      smtp: { ...realSmtp, host: 'mailpit', declaredMode: 'catcher' },
      isProduction: false,
    })).toEqual({ ok: true, reason: 'ok' })
  })

  it('allows a deliverable inbox with delivering SMTP', () => {
    expect(contactMailGate({ contactEmail: 'contact@agency.ma', smtp: realSmtp }))
      .toEqual({ ok: true, reason: 'ok' })
  })
})
