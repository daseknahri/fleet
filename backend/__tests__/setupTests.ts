import { afterAll } from '@jest/globals'

// Cleanly close the Redis TCP socket after all tests finish
afterAll(async () => {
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
  // R21 reproducibility - close the pooled SMTP transporter too.
  // Every suite file gets a fresh module registry in this worker, so
  // an unclosed mail pool leaks sockets suite after suite inside a
  // shard (ENOBUFS harness family). Lazy + guarded like Redis above:
  // suites that mock mailHelper export only sendMail, and a suite
  // that never sent mail has no transporter to close.
  try {
    const mailHelper = await import('../src/utils/mailHelper.js')
    if (typeof mailHelper.closeMailTransporter === 'function') {
      await mailHelper.closeMailTransporter()
    }
  } catch {
    // Best-effort teardown only, same reasoning as Redis above.
  }
})
