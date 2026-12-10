import 'dotenv/config'
import * as Sentry from '@sentry/node'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'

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
