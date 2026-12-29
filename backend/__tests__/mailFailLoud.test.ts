import { mailHealthState, parseMailCatcherAck, productionMailBootError } from '../src/utils/commercial'

/**
 * Round 6 (29 Dec 2026) - production mail fail-loud. Prod compose
 * silently defaulted SMTP to the internal mailpit catcher, so
 * password-reset and activation mail was captured on-host and never
 * delivered while every surface reported success. One honest state
 * (missing/catcher/ok) now drives /health, the production boot guard
 * and the reset/activation 503 gate. No real credentials exist yet;
 * these fixtures are shapes only.
 */
const realSmtp = {
  host: 'smtp-relay.example-provider.com',
  port: 587,
  user: 'smtp-login',
  pass: 'smtp-key',
  from: 'no-reply@agency.ma',
  declaredMode: 'real',
}
const catcherSmtp = {
  host: 'mailpit',
  port: 1025,
  user: 'mailpit',
  pass: 'mailpit',
  from: 'no-reply@fleetrent.local',
}

describe('mailHealthState', () => {
  it('ok only when mail delivers to real inboxes', () => {
    const health = mailHealthState(realSmtp)
    expect(health.state).toBe('ok')
    expect(health.deliversToRealInboxes).toBe(true)
  })

  it('catcher for the prod mailpit shape', () => {
    const health = mailHealthState(catcherSmtp)
    expect(health.state).toBe('catcher')
    expect(health.deliversToRealInboxes).toBe(false)
    expect(health.warnings).toContain('smtp-catcher-only')
  })

  it('catcher when declared, even on a real-looking host', () => {
    expect(mailHealthState({ ...realSmtp, declaredMode: 'catcher' }).state).toBe('catcher')
  })

  it('missing when unconfigured', () => {
    expect(mailHealthState({}).state).toBe('missing')
    expect(mailHealthState({ host: '', from: '' }).state).toBe('missing')
  })

  it('missing when real host has incomplete credentials', () => {
    expect(mailHealthState({ ...realSmtp, pass: '' }).state).toBe('missing')
    expect(mailHealthState({ ...realSmtp, user: '' }).state).toBe('missing')
  })

  it('missing when the From address is undeliverable (.local)', () => {
    expect(mailHealthState({ ...realSmtp, from: 'no-reply@fleetrent.local' }).state).toBe('missing')
  })

  it('carries the acknowledgement flag for /health', () => {
    expect(mailHealthState(catcherSmtp, true).catcherAcknowledged).toBe(true)
    expect(mailHealthState(catcherSmtp).catcherAcknowledged).toBe(false)
  })
})

describe('parseMailCatcherAck', () => {
  it('only explicit true/1 acknowledges', () => {
    expect(parseMailCatcherAck('true')).toBe(true)
    expect(parseMailCatcherAck(' TRUE ')).toBe(true)
    expect(parseMailCatcherAck('1')).toBe(true)
    expect(parseMailCatcherAck('false')).toBe(false)
    expect(parseMailCatcherAck('yes')).toBe(false)
    expect(parseMailCatcherAck('')).toBe(false)
    expect(parseMailCatcherAck(undefined)).toBe(false)
    expect(parseMailCatcherAck(null)).toBe(false)
  })
})

describe('productionMailBootError', () => {
  it('refuses production catcher without ack, naming vars and the ack', () => {
    const error = productionMailBootError({ isProduction: true, smtp: catcherSmtp })
    expect(error).toMatch(/mail state is 'catcher'/)
    expect(error).toMatch(/BC_SMTP_HOST/)
    expect(error).toMatch(/BC_SMTP_PASS/)
    expect(error).toMatch(/BC_SMTP_MODE=real/)
    expect(error).toMatch(/MAIL_CATCHER_ACK=true/)
  })

  it('refuses production missing without ack', () => {
    expect(productionMailBootError({ isProduction: true, smtp: {} }))
      .toMatch(/mail state is 'missing'/)
    expect(productionMailBootError({
      isProduction: true,
      smtp: { ...realSmtp, from: 'no-reply@fleetrent.local' },
    })).toMatch(/mail state is 'missing'/)
  })

  it('boots production catcher only with explicit ack', () => {
    expect(productionMailBootError({
      isProduction: true,
      catcherAcknowledged: true,
      smtp: catcherSmtp,
    })).toBeNull()
  })

  it('boots production with real SMTP and no ack', () => {
    expect(productionMailBootError({ isProduction: true, smtp: realSmtp })).toBeNull()
  })

  it('dev/test catcher is unchanged (no refusal outside production)', () => {
    expect(productionMailBootError({ isProduction: false, smtp: catcherSmtp })).toBeNull()
    expect(productionMailBootError({ isProduction: false, smtp: {} })).toBeNull()
  })

  it('CI is exempt even in production shape', () => {
    expect(productionMailBootError({
      isProduction: true,
      ci: true,
      smtp: { ...catcherSmtp, ci: true },
    })).toBeNull()
  })
})
