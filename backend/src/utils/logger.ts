import winston, { format, transports } from 'winston'
import * as helper from './helper'
import * as env from '../config/env.config'
import * as Sentry from '@sentry/node'

/**
 * Enables logging.
 *
 * @type {boolean}
 */
let enableLogs = true

/**
 * Enables error logging.
 *
 * @type {boolean}
 */
let enableErrorLogs = true

/**
 * Winston log message format.
 */
const logFormat = format.printf(({ timestamp, level, message }) =>
  `${timestamp} ${level}: ${message}`
)

/**
 * Winston logger instance configuration.
 */
const logger = winston.createLogger({
  level: 'info',
  format: format.combine(
    format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    format.errors({ stack: true }),
    format.json(),
    format.prettyPrint()
  ),
  transports: [
    new transports.Console({
      format: format.combine(format.colorize(), logFormat),
    }),
    // R13-ROB-04 — rotation without a new dependency
    // (winston-daily-rotate-file is not installed): each file rotates
    // at 10 MB and at most 14 error / 7 all files are kept, i.e. the
    // 14-day error / 7-day all retention as a file count, not a date.
    // Rotation does NOT purge history: log files written before the
    // ROB-04 redaction wiring may still hold unredacted PII. The old
    // files under the repo logs/ directory were purged with the
    // round-14 ROB-04 fix (10 Dec 2026); the deployed container's
    // logs/ still needs the same one-time purge after deploy — an
    // operator step, not done by the code.
    new transports.File({ filename: 'logs/error.log', level: 'error', format: logFormat, maxsize: 10 * 1024 * 1024, maxFiles: 14 }),
    new transports.File({ filename: 'logs/all.log', level: 'info', format: logFormat, maxsize: 10 * 1024 * 1024, maxFiles: 7 }),
  ],
})

/**
 * Log levels supported.
 */
type LogLevel = 'info' | 'warn' | 'error'

/**
 * Core logging function used by exported log methods.
 *
 * @param {LogLevel} level - The log level ('info', 'warn', or 'error').
 * @param {string} message - The main log message.
 * @param {*} [obj] - Optional additional data to log (object or string).
 */
const log = (level: LogLevel, message: string, obj?: any): void => {
  if (!enableLogs || (level === 'error' && !enableErrorLogs)) {
    return
  }

  // ROB-04 (round 14) — a plain-string obj is interpolated raw, so
  // it goes through redactText (email masking) first; objects go
  // through the redacting safeStringify as before.
  // R15 (FE A1) — the message itself is redacted on every path:
  // call sites interpolate emails/tokens/URLs into it, and the raw
  // form used to reach both the file log and Sentry extras.
  const safeMessage = helper.redactText(message)
  const finalMessage = obj ? `${safeMessage} ${typeof obj === 'string' ? helper.redactText(obj) : helper.safeStringify(obj)}` : safeMessage

  if (level === 'error') {
    // R13-ROB-04 — call sites pass `{ body, err }` so the body goes
    // through the redacting safeStringify instead of being interpolated
    // into the message string; unwrap the Error here so the stack is
    // still logged (a plain safeStringify of an Error is `{}`).
    // ROB-04 (round 14) — err.message/stack are free text, so they go
    // through redactText (email masking) before interpolation;
    // redactForLog cannot see PII inside a plain string.
    const errObj = obj instanceof Error
      ? obj
      : (obj !== null && typeof obj === 'object' && (obj as { err?: unknown }).err instanceof Error
        ? (obj as { err: Error }).err
        : undefined)
    if (errObj) {
      const extras = obj instanceof Error ? undefined : { ...(obj as Record<string, unknown>) }
      if (extras) {
        delete extras.err
      }
      const extraText = extras && Object.keys(extras).length > 0 ? ` ${helper.safeStringify(extras)}` : ''
      logger.error(`${safeMessage} ${helper.redactText(errObj.message)}\n${helper.redactText(errObj.stack || '')}${extraText}`)

      // Report to Sentry
      if (env.ENABLE_SENTRY) {
        // Capture the error and stack trace
        Sentry.withScope((scope) => {
          scope.setLevel('error')
          scope.setExtra('log_message', safeMessage)
          scope.setExtra('log_obj', helper.safeStringify(extras ?? obj))
          // R15 (FE B2) — never hand Sentry the raw Error: its
          // message/stack can embed emails/tokens (Mongo duplicate
          // keys, mail errors). A sanitised copy keeps the shape;
          // instrument.ts beforeSend scrubs again as a backstop.
          const sanitised = new Error(helper.redactText(errObj.message))
          sanitised.name = errObj.name
          sanitised.stack = helper.redactText(errObj.stack || '')
          Sentry.captureException(sanitised)
        })
      }
    } else {
      logger.error(finalMessage)

      if (env.ENABLE_SENTRY) {
        if (obj) {
          // If obj is not an Error but some extra data, add it as extra info
          Sentry.withScope(scope => {
            scope.setExtra('extra_data', helper.safeStringify(obj))
            Sentry.captureMessage(safeMessage)
          })
        } else {
          // No extra data; just capture the message
          Sentry.captureMessage(safeMessage)
        }
      }
    }
  } else {
    logger[level](finalMessage)
  }
}

/**
 * Logs an informational message.
 *
 * @param {string} message - The message to log.
 * @param {*} [obj] - Optional additional data.
 */
export const info = (message: string, obj?: any): void => log('info', message, obj)

/**
 * Logs a warning message.
 *
 * @param {string} message - The message to log.
 * @param {*} [obj] - Optional additional data.
 */
export const warn = (message: string, obj?: any): void => log('warn', message, obj)

/**
 * Logs an error message.
 *
 * @param {string} message - The message to log.
 * @param {unknown} [obj] - Optional additional error or data.
 */
export const error = (message: string, obj?: unknown): void => log('error', message, obj)

/**
 * Enables all logging.
 */
export const enableLogging = (): void => {
  enableLogs = true
}

/**
 * Disables all logging.
 */
export const disableLogging = (): void => {
  enableLogs = false
}

/**
 * Enables error logging.
 */
export const enableErrorLogging = (): void => {
  enableErrorLogs = true
}

/**
 * Disables error logging.
 */
export const disableErrorLogging = (): void => {
  enableErrorLogs = false
}
