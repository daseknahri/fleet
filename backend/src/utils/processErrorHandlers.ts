import process from 'node:process'
import * as logger from './logger'

/**
 * R13-ROB-07 - process-level fatal-error handlers for the backend
 * server entrypoint (backend/src/index.ts). Until this fix the process
 * had no `unhandledRejection` / `uncaughtException` handlers at all:
 * any floating promise rejection crashed the process with Node's bare
 * default message and no log line, and an uncaught exception did the
 * same with no chance of a clean restart signal.
 *
 * Decision: log + exit(1), NOT keep-alive. An unhandled rejection or
 * uncaught exception means the process is in an unknown state (a
 * half-finished write, a torn in-memory cache); serving further
 * requests from it risks corrupt data. The process manager (Coolify /
 * Docker restart policy) restarts the process, which is the recovery
 * path. Keeping the process alive would only hide the fault until a
 * customer hit the corrupted state.
 *
 * The exit function is injectable so tests can observe the decision
 * without killing the jest worker. The returned function unregisters
 * both listeners (tests; index.ts ignores it).
 */
export const registerProcessErrorHandlers = (exit: (code: number) => void = (code: number): void => {
  process.exit(code)
}): (() => void) => {
  const onUnhandledRejection = (reason: unknown): void => {
    logger.error('[process] Unhandled promise rejection; exiting', reason)
    exit(1)
  }
  const onUncaughtException = (err: Error): void => {
    logger.error('[process] Uncaught exception; exiting', err)
    exit(1)
  }
  process.on('unhandledRejection', onUnhandledRejection)
  process.on('uncaughtException', onUncaughtException)
  return (): void => {
    process.removeListener('unhandledRejection', onUnhandledRejection)
    process.removeListener('uncaughtException', onUncaughtException)
  }
}
