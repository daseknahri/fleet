import './monitoring/instrument' // R13-ROB-05 — must precede every other import; instrument.ts itself imports dotenv/config first. Defence in depth alongside the `--import` preload in backend/Dockerfile:13.
import 'dotenv/config'
import process from 'node:process'
import fs from 'node:fs/promises'
import http from 'node:http'
import https, { ServerOptions } from 'node:https'
import * as env from './config/env.config'
import * as databaseHelper from './utils/databaseHelper'
import app from './app'
import { startReminderScheduler } from './utils/reminderScheduler'
import { startCheckoutSweeper } from './utils/checkoutSweeper'
import { startWebhookDispatchScheduler } from './utils/webhookDispatch'
import { startFleetHeartbeatScheduler } from './utils/fleetRegistry'
import * as logger from './utils/logger'
import { registerProcessErrorHandlers } from './utils/processErrorHandlers'

/**
 * Creates and returns an HTTP or HTTPS server based on environment configuration.
 * 
 * @returns {Promise<http.Server | https.Server>} The server instance
 */
// R13-ROB-07 - log + exit(1) on unhandled rejections / uncaught
// exceptions (see processErrorHandlers.ts for the reasoning).
// Registered here, in the entrypoint only - never in app.ts, which
// the suites import - so a test worker is never killed by it.
registerProcessErrorHandlers()

const createServer = async (): Promise<http.Server | https.Server> => {
  if (env.HTTPS) {
    https.globalAgent.maxSockets = Infinity
    const [privateKey, certificate] = await Promise.all([
      fs.readFile(env.PRIVATE_KEY, 'utf8'),
      fs.readFile(env.CERTIFICATE, 'utf8'),
    ])
    const credentials: ServerOptions = { key: privateKey, cert: certificate }
    return https.createServer(credentials, app)
  }

  http.globalAgent.maxSockets = Infinity
  return http.createServer(app)
}

/**
 * Shutdown timeout duration in milliseconds.
 * If server shutdown takes longer than this, the process will be forcefully exited.
 * 
 * @constant {number}
 */
const shutdownTimeoutMs = 10_000

/**
 * Starts the server and sets up graceful shutdown handlers.
 */
const start = async (): Promise<void> => {
  try {
    const connected = await databaseHelper.connect(env.DB_URI, env.DB_SSL, env.DB_DEBUG)
    const initialized = await databaseHelper.initialize()

    if (!connected || !initialized) {
      logger.error('Failed to connect or initialize the database')
      process.exit(1)
    }

    // GA-PAR-13: the reminders scheduler starts ONLY here, in the
    // server entrypoint, after the database is ready — never from
    // app.ts (which the P0 suites import), so no tick can fire during
    // tests. Kill-switch: BC_REMINDERS_SCHEDULER=off.
    startReminderScheduler()

    // F2 / W4 GAP-04: the checkout sweeper starts ONLY here, same
    // contract as the reminders scheduler — never from app.ts.
    // Kill-switch: BC_CHECKOUT_SWEEPER=off.
    startCheckoutSweeper()

    // R36 (gap-hunt #7): outbound webhook retry tick, same
    // entrypoint-only contract. Kill-switch: BC_WEBHOOK_DISPATCH=off.
    startWebhookDispatchScheduler()

    // R36 (gap-hunt #8): fleet registry heartbeat, DARK by
    // default (BC_FLEET_REGISTRY_ENABLED unset/false sends
    // nothing; phone-home consent ruling still owed).
    startFleetHeartbeatScheduler()

    const protocol = env.HTTPS ? 'HTTPS' : 'HTTP'
    const server = await createServer()
    // R13-ROB-07 - bound how long a hung upstream or slow client can
    // hold a connection: 120 s to complete a request (Node default
    // is 300 s), 60 s to send the full headers (Node default). A
    // timeout here closes the socket; it is not a keep-alive.
    server.requestTimeout = 120_000
    server.headersTimeout = 60_000

    server.listen(env.PORT, () => {
      logger.info(`${protocol} server is running on port ${env.PORT}`)
    })

    const shutdown = async (signal: string): Promise<void> => {
      logger.info(`Received ${signal}. Gracefully stopping server...`)

      // Force shutdown if close hangs after timeout
      const shutdownTimeout = setTimeout(() => {
        logger.warn('Forced shutdown due to timeout')
        process.exit(1)
      }, shutdownTimeoutMs)

      server.close(async () => {
        clearTimeout(shutdownTimeout)
        logger.info(`${protocol} server closed`)
        await databaseHelper.close(true)
        process.exit(0)
      })
    }

    ['SIGINT', 'SIGTERM', 'SIGQUIT'].forEach((signal) => process.once(signal, shutdown))
  } catch (err) {
    logger.error('Server failed to start', err)
    process.exit(1)
  }
}

start() // Start server
