import env from '@/config/env.config'
import {
  createErrorReporter,
  installGlobalErrorHandlers,
  type ErrorReporter,
} from '@/utils/errorReportingCore'

/**
 * R33 (gap-hunt #5) - frontend error reporting wiring.
 * Dark unless VITE_BC_SENTRY_DSN_FRONTEND was set at build time:
 * no DSN = no handlers, no network, app unchanged. The DSN is
 * a build-time value per client copy (provision pack emits it
 * empty; the operator fills it in Coolify env and rebuilds to
 * turn reporting on). See errorReportingCore.ts for the
 * scrubbing contract.
 */
let reporter: ErrorReporter | null = null

export const initErrorReporting = (): ErrorReporter => {
  if (!reporter) {
    reporter = createErrorReporter({
      dsn: env.SENTRY_DSN,
      surface: 'frontend',
      getUrl: () => window.location.href,
      environment: import.meta.env.MODE,
    })
    installGlobalErrorHandlers(reporter)
  }
  return reporter
}

/** Capture one error (ErrorBoundary). No-op when dark. */
export const captureError = (error: unknown, context?: string): void => {
  void initErrorReporting().capture(error, context)
}
