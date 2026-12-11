import 'dotenv/config'
import * as Sentry from '@sentry/node'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import * as helper from '../utils/helper'

/**
 * R15 (FE B2) — Sentry scrubbing. `sendDefaultPii: false` does not
 * scrub exception text: Mongo duplicate-key errors embed emails,
 * mail errors embed addresses, and log extras can carry token URLs.
 * Every event/breadcrumb is run through the same redaction the file
 * log uses before it leaves the process. Exported for unit tests.
 */
const scrubValue = (value: unknown): unknown => {
  if (typeof value === 'string') {
    return helper.redactText(value)
  }
  if (Array.isArray(value)) {
    return value.map(scrubValue)
  }
  if (value !== null && typeof value === 'object') {
    return helper.redactForLog(value)
  }
  return value
}

export const scrubSentryBreadcrumb = (breadcrumb: Record<string, unknown>): Record<string, unknown> => {
  if (typeof breadcrumb.message === 'string') {
    breadcrumb.message = helper.redactText(breadcrumb.message)
  }
  if (breadcrumb.data !== undefined) {
    breadcrumb.data = scrubValue(breadcrumb.data)
  }
  return breadcrumb
}

export const scrubSentryEvent = (event: Record<string, any>): Record<string, any> => {
  const exceptionValues = event.exception?.values
  if (Array.isArray(exceptionValues)) {
    for (const value of exceptionValues) {
      if (typeof value?.value === 'string') {
        value.value = helper.redactText(value.value)
      }
      const frames = value?.stacktrace?.frames
      if (Array.isArray(frames)) {
        for (const frame of frames) {
          if (frame?.vars !== undefined) {
            frame.vars = scrubValue(frame.vars)
          }
        }
      }
    }
  }
  if (typeof event.message === 'string') {
    event.message = helper.redactText(event.message)
  } else if (event.message && typeof event.message === 'object') {
    if (typeof event.message.message === 'string') {
      event.message.message = helper.redactText(event.message.message)
    }
    if (Array.isArray(event.message.params)) {
      event.message.params = event.message.params.map(scrubValue)
    }
  }
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map((crumb: Record<string, unknown>) => scrubSentryBreadcrumb(crumb))
  }
  if (event.extra !== undefined) {
    event.extra = scrubValue(event.extra)
  }
  if (event.contexts !== undefined) {
    event.contexts = scrubValue(event.contexts)
  }
  if (event.request && typeof event.request === 'object') {
    // The request URL/query can carry confirm-email/check-token
    // credentials in the path; headers/cookies are dropped outright.
    if (typeof event.request.url === 'string') {
      event.request.url = helper.redactText(event.request.url)
    }
    if (event.request.query_string !== undefined) {
      event.request.query_string = scrubValue(event.request.query_string)
    }
    delete event.request.headers
    delete event.request.cookies
    if (event.request.data !== undefined) {
      event.request.data = scrubValue(event.request.data)
    }
  }
  if (event.user && typeof event.user === 'object') {
    delete event.user.email
    delete event.user.ip_address
    delete event.user.username
  }
  return event
}

// NEW-P2-12 — init only with a DSN present, so an explicit
// BC_ENABLE_SENTRY=true without a DSN can never break boot.
if (env.ENABLE_SENTRY && env.SENTRY_DSN_BACKEND) {
  if (env.SENTRY_TRACES_SAMPLE_RATE === 0) {
    logger.info('[Sentry] Traces sample rate is set to 0, no transactions will be sent.')
  }
  Sentry.init({
    dsn: env.SENTRY_DSN_BACKEND,
    environment: process.env.NODE_ENV || 'development',
    // ROB-04 — never send default PII (request headers, IP, user
    // context) to Sentry. For more info visit:
    // https://docs.sentry.io/platforms/javascript/guides/node/configuration/options/#sendDefaultPii
    sendDefaultPii: false,
    // R15 (FE B2) — scrub exception/message/breadcrumb/extra text
    // (see scrubSentryEvent above) on every event, including the
    // Express error handler's captures.
    beforeSend: (event) => scrubSentryEvent(event as Record<string, any>) as typeof event,
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb as Record<string, unknown>) as typeof breadcrumb,
    // Set tracesSampleRate to 1.0 to capture 100%
    // of transactions for tracing.
    // We recommend adjusting this value in production
    // 0.1 means 10% of transactions will be sent to Sentry
    // Learn more at
    // https://docs.sentry.io/platforms/javascript/guides/node/configuration/options/#tracesSampleRate
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
  })
  // ROB-04 — never log the DSN value; the fact of init is enough.
  logger.info('[Sentry] Initialized.')
} else {
  logger.info('[Sentry] Skipped: Disabled or missing DSN.')
}
