import { afterAll } from '@jest/globals'

// Cleanly close the Redis TCP socket after all tests finish
afterAll(async () => {
  // R23 - close the shared keep-alive app request servers/agents
  // (appRequest.ts) so pooled sockets never leak suite to suite
  // inside a shard. Same globalThis-closer pattern as the mail
  // pool below: never import the helper here, suites that never
  // loaded it (or left a stale no-op closer) stay safe.
  try {
    const closeAppRequests = (globalThis as { __gaCloseAppRequests?: () => Promise<void> }).__gaCloseAppRequests
    if (typeof closeAppRequests === 'function') {
      await closeAppRequests()
    }
  } catch {
    // Best-effort teardown only, same reasoning as Redis below.
  }
  // NOTE (L4d / F4 W1 #8): redis is imported LAZILY here, not at the
  // top of this file. A static import would load the real client
  // before any test file evaluates, and a later
  // jest.unstable_mockModule('../src/config/redis.js') (f4Lifecycle's
  // in-memory token bucket) cannot replace an already-loaded ESM
  // module - the limiter would keep the real client, fail open
  // against the unreachable host-side Redis, and the burst tests
  // would see 0x429. Lazy import keeps this teardown identical for
  // every suite (real client elsewhere, mock in f4) while letting
  // the mock win where it is registered.
  try {
    const { default: redis } = await import('../src/config/redis.js')
    try {
      await redis.quit()
    } catch {
      redis.disconnect()
    }
  } catch {
    // Best-effort teardown only. Suites that called
    // jest.resetModules() leave the main ESM registry empty, so this
    // import re-loads the redis -> logger -> helper/@sentry graph and
    // can hit Jest 30's ESM loader race ("Module cache already has
    // entry ... This is a bug in Jest"). That must not fail an
    // otherwise-finished suite; the socket is closed by process exit
    // (--forceExit in the gate) in that case.
  }
  // R21 reproducibility + R22 integrator - close the pooled SMTP
  // transporter too (closeMailTransporter), but NEVER by importing
  // mailHelper here: that dynamic import loads nodemailer ESM in
  // the main registry and crashes the shard worker ("Module cache
  // already has entry ...nodemailer...url.js", uncaught) after
  // suites that resetModules/isolateModules (sentry.test). The
  // real mailHelper registers its closer on globalThis at module
  // load; suites that mock mailHelper or never load it register
  // nothing (or leave a stale no-op closer), so this stays safe.
  try {
    const close = (globalThis as { __gaCloseMailTransporter?: () => Promise<void> }).__gaCloseMailTransporter
    if (typeof close === 'function') {
      await close()
    }
  } catch {
    // Best-effort teardown only, same reasoning as Redis above.
  }
})
