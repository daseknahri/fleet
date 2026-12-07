import * as nodemailer from 'nodemailer'
import type { SendMailOptions, SentMessageInfo, TransportOptions, Transporter } from 'nodemailer'
import * as env from '../config/env.config'

/**
 * A cached promise of the Nodemailer Transporter to prevent 
 * redundant initialization and race conditions.
 */
let transporterPromise: Promise<Transporter> | null = null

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

    if (env.CI) {
      const testAccount = await nodemailer.createTestAccount()
      transporterOptions = {
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false, // Ethereal uses STARTTLS
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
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
        maxConnections: 5, // Max simultaneous connections to the server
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
  transporterPromise = transporterPromise.catch((err) => {
    transporterPromise = null
    throw err
  })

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


