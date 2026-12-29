import * as nodemailer from 'nodemailer'
import type { SendMailOptions, SentMessageInfo, TransportOptions, Transporter } from 'nodemailer'
import * as env from '../config/env.config'

/**
 * A cached promise of the Nodemailer Transporter to prevent 
 * redundant initialization and race conditions.
 */
let transporterPromise: Promise<Transporter> | null = null

/**
 * R21 reproducibility - a loopback / mail-catcher SMTP host (the local
 * Mailpit the Jest harness points BC_SMTP_HOST at) must win over the CI
 * Ethereal fallback below. Before this, BC_CI=true made every Jest
 * suite ignore the configured 127.0.0.1:1025 catcher and call
 * nodemailer.createTestAccount() (external HTTPS + smtp.ethereal.email)
 * once per suite module registry. Under parallel lanes that external
 * account creation + verify() is the mailer flake family behind the
 * user.test resend 500/503 cascades (R17/R20): Mailpit was healthy and
 * listening the whole time, it was simply never used.
 */
export const isLoopbackSmtpHost = (host?: string): boolean => [
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
  'mailpit',
].includes((host || '').trim().toLowerCase())

export const shouldUseEthereal = (ci: boolean, host?: string): boolean => ci && !isLoopbackSmtpHost(host)

/**
 * Initializes and returns a Nodemailer Transporter.
 * 
 * If running in a CI environment, it generates a temporary Ethereal test account.
 * Otherwise, it uses the SMTP configuration provided in the environment variables.
 * @returns {Promise<Transporter>} The initialized transporter instance.
 * @throws {Error} If the SMTP configuration is invalid or connection fails.
 */
const createTransporter = async (): Promise<Transporter> => {
  if (transporterPromise) {
    return transporterPromise
  }

  transporterPromise = (async () => {
    let transporterOptions: TransportOptions | any

    if (shouldUseEthereal(env.CI, env.SMTP_HOST)) {
      const testAccount = await nodemailer.createTestAccount()
      transporterOptions = {
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false, // Ethereal uses STARTTLS
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
        pool: true,
        maxConnections: 2,
        maxMessages: 100,
        // R13-ROB-01 - bound the SMTP handshake so a hung server fails
        // fast instead of hanging the request forever.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
      }
    } else {
      transporterOptions = {
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465, // true for 465 (Implicit TLS), false for other ports (STARTTLS)
        auth: {
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
        },
        pool: true, 
        maxConnections: env.CI ? 2 : 5, // CI/test: smaller socket budget per suite process
        maxMessages: 100, // Max messages to send per connection
        // R13-ROB-01 - bound the SMTP handshake so a hung server fails
        // fast instead of hanging the request forever.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
      }
    }

    const transporter = nodemailer.createTransport(transporterOptions)
    
    // Verify connection on startup to catch config errors early
    await transporter.verify()
    
    return transporter
  })()

  // R13-ROB-01 - a rejected cached promise used to be replayed forever:
  // a transient SMTP outage at first mail (e.g. a verify() ECONNREFUSED)
  // poisoned every later sendMail for the process lifetime. Reset the
  // cache on rejection so the next sendMail retries createTransporter()
  // (and verify()) instead of replaying the stale rejection.
  const created = transporterPromise
  const guarded: Promise<Transporter> = created.catch((err) => {
    // Only clear the cache if it still holds this creation - a
    // closeMailTransporter() + fresh sendMail() may have replaced it.
    if (transporterPromise === guarded) {
      transporterPromise = null
    }
    throw err
  })
  transporterPromise = guarded

  return transporterPromise
}

/**
 * Sends an email using the configured SMTP transporter.
 * * @example
 * await sendMail({
 * from: '"Admin" <admin@example.com>',
 * to: "user@example.com",
 * subject: "Hello",
 * text: "Welcome to the platform!"
 * });
 *
 * @param {SendMailOptions} mailOptions - The email content (to, from, subject, body).
 * @returns {Promise<SentMessageInfo>} Result containing messageId and accepted recipients.
 */
export const sendMail = async (mailOptions: SendMailOptions): Promise<SentMessageInfo> => {
  const transporter = await createTransporter()
  return transporter.sendMail(mailOptions)
}

/**
 * R21 reproducibility - close the pooled transporter and clear the
 * cache. Jest gives every suite file a fresh module registry in the
 * same worker process, so a pooled transporter that is never closed
 * leaks its SMTP sockets suite after suite inside a shard (one of the
 * socket-budget drains behind the ENOBUFS harness flakes). The test
 * teardown (setupTests) calls this after every suite; a later
 * sendMail simply recreates the transporter. No-op when no mail was
 * sent. Production code does not call this.
 */
export const closeMailTransporter = async (): Promise<void> => {
  const pending = transporterPromise
  transporterPromise = null
  if (!pending) {
    return
  }
  try {
    const transporter = await pending
    transporter.close()
  } catch {
    // A failed creation already reset the cache (see createTransporter);
    // closing must never throw into a test teardown.
  }
}


/**
 * R22 integrator - register the closer on globalThis at module load.
 * The Jest teardown (setupTests) must NOT dynamic-import this module:
 * suites that resetModules/isolateModules (sentry.test) load
 * nodemailer ESM inside an isolated registry, and a teardown import
 * in the main registry then crashes the whole shard worker with
 * Jest's "Module cache already has entry ...nodemailer...url.js"
 * bug (uncaught, try/catch cannot save it; R22 shard 8 + isolated
 * sentry both died this way). The teardown instead calls this
 * global, which the most recently loaded real mailHelper registered;
 * suites that mock mailHelper never register, and a stale closer
 * from an earlier suite is a harmless no-op (cache already null).
 */
(globalThis as { __gaCloseMailTransporter?: () => Promise<void> }).__gaCloseMailTransporter = closeMailTransporter
