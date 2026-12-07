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
    // Rotation does NOT purge history: log files written before this
    // change may still hold unredacted PII — purging them is an
    // operator step after deploy, not done by the code.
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

  const finalMessage = obj ? `${message} ${typeof obj === 'string' ? obj : helper.safeStringify(obj)}` : message

  if (level === 'error') {
    // R13-ROB-04 — call sites pass `{ body, err }` so the body goes
    // through the redacting safeStringify instead of being interpolated
    // into the message string; unwrap the Error here so the stack is
    // still logged (a plain safeStringify of an Error is `{}`).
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
      logger.error(`${message} ${errObj.message}\n${errObj.stack}${extraText}`)

      // Report to Sentry
      if (env.ENABLE_SENTRY) {
        // Capture the error and stack trace
        Sentry.withScope((scope) => {
          scope.setLevel('error')
          scope.setExtra('log_message', message)
          scope.setExtra('log_obj', helper.safeStringify(extras ?? obj))
          Sentry.captureException(errObj)
        })
      }
    } else {
      logger.error(finalMessage)

      if (env.ENABLE_SENTRY) {
        if (obj) {
          // If obj is not an Error but some extra data, add it as extra info
          Sentry.withScope(scope => {
            scope.setExtra('extra_data', helper.safeStringify(obj))
            Sentry.captureMessage(message)
          })
        } else {
          // No extra data; just capture the message
          Sentry.captureMessage(message)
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
