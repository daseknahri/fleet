import { jest } from '@jest/globals'

const TEST_ACCOUNT = { user: 'testuser', pass: 'testpass' }

// Base mock for nodemailer
jest.unstable_mockModule('nodemailer', () => ({
  createTestAccount: jest.fn(async () => TEST_ACCOUNT),
  createTransport: jest.fn(), // We'll define implementation per test
}))

describe('mail module', () => {
  beforeEach(() => {
    jest.resetModules()
    jest.clearAllMocks()
  })

  /**
   * Helper to initialize the environment and mail module for each test
   */
  const setupTest = async (envOverrides: any, messageId = 'mock-id') => {
    jest.unstable_mockModule('../src/config/env.config.js', () => envOverrides)

    const nodemailer = await import('nodemailer')
    const { sendMail, closeMailTransporter, isLoopbackSmtpHost, shouldUseEthereal } = await import('../src/utils/mailHelper.js')

    const sendMailMock = jest.fn(async () => ({ messageId }))
    const verifyMock = jest.fn(async () => true)
    const createTransportMock = nodemailer.createTransport as jest.Mock

    const closeMock = jest.fn()
    createTransportMock.mockReturnValue({
      sendMail: sendMailMock,
      verify: verifyMock,
      close: closeMock,
    })

    return { sendMail, closeMailTransporter, isLoopbackSmtpHost, shouldUseEthereal, nodemailer, sendMailMock, verifyMock, closeMock }
  }

  it('creates Ethereal test account transporter when CI=true', async () => {
    const { sendMail, nodemailer } = await setupTest(
      { CI: true, SMTP_PORT: 587 },
      '123'
    )

    const info = await sendMail({
      from: 'from@example.com',
      to: 'to@example.com',
      subject: 'test',
      text: 'hello',
    })

    expect(nodemailer.createTestAccount).toHaveBeenCalled()
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.ethereal.email',
        auth: TEST_ACCOUNT,
        secure: false,
      })
    )
    expect(info.messageId).toBe('123')
  })

  it('creates real SMTP transporter with secure: true for port 465', async () => {
    const { sendMail, nodemailer } = await setupTest({
      CI: false,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 465,
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
    })

    await sendMail({ to: 'to@example.com', subject: 'SSL', text: 'body' })

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 465,
        secure: true,
      })
    )
  })

  it('creates real SMTP transporter with secure: false for port 587', async () => {
    const { sendMail, nodemailer } = await setupTest({
      CI: false,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 587,
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
    })

    await sendMail({ to: 'to@example.com', subject: 'TLS', text: 'body' })

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 587,
        secure: false,
      })
    )
  })

  // R13-ROB-01 - a rejected transporter promise must not be cached
  // forever: SMTP down at first mail, then up, the second sendMail
  // retries createTransporter()/verify() instead of replaying the
  // stale rejection.
  it('retries transporter creation after a verify() failure instead of replaying the stale rejection', async () => {
    const { sendMail, nodemailer, verifyMock } = await setupTest({
      CI: false,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 587,
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
    })

    verifyMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:587'))

    await expect(sendMail({ to: 'to@example.com', subject: 'first', text: 'body' })).rejects.toThrow('ECONNREFUSED')

    // SMTP back up: the next send retries instead of replaying the failure.
    const info = await sendMail({ to: 'to@example.com', subject: 'second', text: 'body' })
    expect(info.messageId).toBe('mock-id')
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(2)
  })

  // R13-ROB-01 - a hung SMTP server must fail within the configured
  // timeouts instead of hanging the request forever. The bound is
  // enforced by Nodemailer from these options, so the unit-level check
  // is that the transporter is created with them.
  it('passes SMTP timeouts to createTransport for the CI Ethereal transporter', async () => {
    const { sendMail, nodemailer } = await setupTest({ CI: true, SMTP_PORT: 587 })

    await sendMail({ to: 'to@example.com', subject: 'CI', text: 'body' })

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
      })
    )
  })

  it('passes SMTP timeouts to createTransport for the real SMTP transporter', async () => {
    const { sendMail, nodemailer } = await setupTest({
      CI: false,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 587,
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
    })

    await sendMail({ to: 'to@example.com', subject: 'real', text: 'body' })

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
      })
    )
  })

  // R21 reproducibility - the Jest harness sets BC_CI=true AND points
  // BC_SMTP_HOST at the local Mailpit catcher. CI must not override a
  // loopback catcher with an external Ethereal account creation per
  // suite (the R17/R20 user.test mailer cascade).
  it('uses the configured loopback catcher under CI instead of Ethereal', async () => {
    const { sendMail, nodemailer, isLoopbackSmtpHost, shouldUseEthereal } = await setupTest({
      CI: true,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: 1025,
      SMTP_USER: 'dummy',
      SMTP_PASS: 'dummy',
    })

    await sendMail({ to: 'to@example.com', subject: 'catcher', text: 'body' })

    expect(nodemailer.createTestAccount).not.toHaveBeenCalled()
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: '127.0.0.1',
        port: 1025,
        secure: false,
        pool: true,
        maxConnections: 2,
      })
    )
    expect(isLoopbackSmtpHost('localhost')).toBe(true)
    expect(isLoopbackSmtpHost('mailpit')).toBe(true)
    expect(isLoopbackSmtpHost('smtp.sendgrid.net')).toBe(false)
    expect(isLoopbackSmtpHost(undefined)).toBe(false)
    expect(shouldUseEthereal(true, '127.0.0.1')).toBe(false)
    expect(shouldUseEthereal(true, 'smtp.sendgrid.net')).toBe(true)
    expect(shouldUseEthereal(false, 'smtp.sendgrid.net')).toBe(false)
  })

  it('closeMailTransporter closes the pool and the next send recreates it', async () => {
    const { sendMail, closeMailTransporter, nodemailer, closeMock } = await setupTest({
      CI: true,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: 1025,
      SMTP_USER: 'dummy',
      SMTP_PASS: 'dummy',
    })

    await closeMailTransporter() // no mail yet: no-op, must not throw
    await sendMail({ to: 'to@example.com', subject: 'one', text: 'body' })
    await closeMailTransporter()
    expect(closeMock).toHaveBeenCalledTimes(1)
    await sendMail({ to: 'to@example.com', subject: 'two', text: 'body' })
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(2)
  })
})
