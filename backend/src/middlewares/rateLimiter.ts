import type { Request, Response, NextFunction } from 'express'
import redis from '../config/redis'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'

const TOKEN_BUCKET_LUA = `
  local key = KEYS[1]
  local capacity = tonumber(ARGV[1])
  local refillRateMs = tonumber(ARGV[2])
  local now = tonumber(ARGV[3])

  local data = redis.call('HMGET', key, 'tokens', 'lastTime')
  local tokens = tonumber(data[1])
  local lastTime = tonumber(data[2])

  if not tokens then
    tokens = capacity
    lastTime = now
  else
    local timePassed = now - lastTime
    local tokensToAdd = math.floor(timePassed / refillRateMs)
    if tokensToAdd > 0 then
      tokens = math.min(capacity, tokens + tokensToAdd)
      lastTime = lastTime + (tokensToAdd * refillRateMs)
    end
  end

  if tokens > 0 then
    tokens = tokens - 1
    redis.call('HMSET', key, 'tokens', tokens, 'lastTime', lastTime)
    redis.call('EXPIRE', key, 3600) 
    return {1, tokens}
  else
    redis.call('HMSET', key, 'tokens', tokens, 'lastTime', lastTime)
    redis.call('EXPIRE', key, 3600)
    return {0, tokens}
  end
`

const isTest = env.CI

// R13-SEC-06 — a Redis failure used to fail OPEN for every bucket at once
// (the catch below just called next()), so a Redis outage silently
// disabled all limiters. Buckets now declare whether they fail closed:
// auth + checkout fail CLOSED (503) — an outage must never hand out
// unlimited sign-in / checkout attempts. Low-risk buckets (mail,
// license, signing) still fail open, but the failure is logged so it
// alerts instead of passing silently.
const createRateLimiter = (
  scope: string,
  capacity: number = env.RATE_LIMIT_CAPACITY,
  refillRateMs: number = env.RATE_LIMIT_REFILL_RATE_MS,
  options?: { failClosed?: boolean },
) => async (req: Request, res: Response, next: NextFunction) => {
  if (isTest && !req.headers['x-test-rate-limit']) {
    return next()
  }

  const ip = req.ip || req.socket.remoteAddress || '127.0.0.1'
  const redisKey = `ratelimit:${scope}:${ip}`
  const now = Date.now()

  try {
    const result = (await redis.eval(
      TOKEN_BUCKET_LUA,
      1,
      redisKey,
      capacity,
      refillRateMs,
      now
    )) as [number, number]

    const allowed = result[0] === 1
    const remainingTokens = result[1]

    res.setHeader('RateLimit-Limit', capacity)
    res.setHeader('RateLimit-Remaining', remainingTokens)

    if (allowed) {
      return next()
    }

    return res.status(429).json({
      message: 'Too many requests, please try again later.',
    })
  } catch (err) {
    logger.error(`[rateLimiter:${scope}] Redis failure`, err)
    if (options?.failClosed) {
      return res.status(503).json({
        message: 'Service temporarily unavailable, please try again later.',
      })
    }
    return next()
  }
}

// Default scope guards the authentication endpoints; its Redis key layout
// (ratelimit:auth:<ip>) and behaviour are unchanged, except a Redis
// failure now fails CLOSED (R13-SEC-06).
export const rateLimiter = createRateLimiter('auth', undefined, undefined, { failClosed: true })

// Separate bucket for the public contact-form mail endpoint, so mail abuse
// cannot drain the sign-in bucket of the same IP (and vice versa).
export const mailRateLimiter = createRateLimiter('mail')

// F4 / W1 #8 (= W4 GAP-01) — the public checkout surface (checkout +
// confirmPaymentIntent) creates guest users, sends activation emails
// and creates live Stripe customers/sessions per anonymous request,
// so it gets its OWN bucket, like mail/sign above: checkout abuse can
// never drain the sign-in bucket of the same IP (and vice versa). The
// budget is the same env default as the auth bucket (capacity 10,
// one token per 2 s) — the same budget upstream applied to checkout.
// Anonymous-capable by design: the limiter keys on IP only, no auth
// middleware is added (checkout identity comes from the body).
// R13-SEC-06: like auth, a Redis failure fails CLOSED here.
export const checkoutRateLimiter = createRateLimiter('checkout', undefined, undefined, { failClosed: true })

// GA-PAR-12: the public online-signing surface is unauthenticated by
// design (the capability token is the credential), so it gets its OWN
// stricter buckets — separate Redis scopes, so signing traffic can
// never drain the auth/mail buckets of the same IP (and vice versa),
// and no staff route is throttled by these limiters. Token-bucket
// mapping of the shipped budgets: GET summary = burst 30, then one
// token per 30 s (a sustained 30 per 15 min per IP); POST sign =
// burst 10, then one token per 90 s (a sustained 10 per 15 min per IP).
export const signGetRateLimiter = createRateLimiter('sign-get', 30, 30000)
export const signPostRateLimiter = createRateLimiter('sign-post', 10, 90000)

// Guided QR inspection upload: phone page, capability token only.
// GET burst 30/30s; uploads burst 20 then 1 per 15s (7 slots + video
// + retakes fit, abuse cannot fill the contracts store).
export const inspectGetRateLimiter = createRateLimiter('inspect-get', 30, 30000)
export const inspectPostRateLimiter = createRateLimiter('inspect-post', 20, 15000)

// R13-SEC-09 — the unauthenticated country-code lookup gets its own
// bucket (burst 30, then 1 token per 30 s per IP), so a trivial loop
// cannot burn the paid ipinfo quota. The per-IP cache in ipinfoHelper
// means a legitimate client hits ipinfo at most once per TTL anyway.
export const ipinfoRateLimiter = createRateLimiter('ipinfo', 30, 30000)

// R13-SEC-04 — the anonymous license upload endpoint (createLicense)
// gets its own bucket: burst 5, then 1 token per 60 s per IP.
// Chosen defaults for an anonymous 10 MB upload: a legitimate
// checkout uploads one file, abuse cannot fill the disk. The
// capability filename already expires (tempFileCapability), but no
// sweep existed — see sweepExpiredTempLicenses in checkoutSweeper.
export const licenseRateLimiter = createRateLimiter('license', 5, 60000)

// R30 (gap-hunt #1) - the public catalogue/search doors were the only
// anonymous surface with no limiter, and two of them are the most
// expensive anonymous queries in the app (frontend-cars runs the full
// availability aggregation at size up to 1000, frontend-suppliers its
// own aggregation) on a 1-CPU backend: an anonymous loop was a cheap
// CPU-exhaustion / catalogue-scrape lever. One shared 'search' bucket
// covers frontend-cars, frontend-suppliers, fleet-summary, the public
// location/country reads, settings and (R32 gap-hunt #7) the public
// commercial pricing read - the last public GET without a bucket. Generous on purpose - burst 60
// absorbs a homepage fan-out plus filter fiddling and shared-NAT
// shoppers, then 1 token per 2 s (30/min sustained per IP) bounds a
// scrape loop. Fail-OPEN like ipinfo (no failClosed): a Redis outage
// must never blank the storefront. Its own scope, so search abuse can
// never drain the auth/checkout buckets of the same IP (and vice
// versa) - the established bucket-separation rule.
export const searchRateLimiter = createRateLimiter('search', 60, 2000)

// R32 (gap-hunt #7) - signout was the last auth-surface write with
// no bucket: an anonymous loop could pin a slice of the 1-CPU
// backend on JWT verification + cookie clearing while every
// sibling door correctly 429'd. Its OWN scope at the auth budget
// (burst 10, then 1 token per 2 s per IP), deliberately not the
// auth bucket itself: signout abuse must never drain the sign-in
// bucket of a shared-NAT IP and lock real operators out. Fail-OPEN
// (no failClosed), unlike sign-in: a Redis outage must never trap
// a session by refusing to clear its cookie / revoke it - the
// revocation still runs, only the metering is lost.
export const signoutRateLimiter = createRateLimiter('signout', 10, 2000)

// R36 (gap-hunt #3) - public waitlist / abandoned-checkout capture
// doors: anonymous writes storing a contact, so their OWN bucket
// (burst 10, then 1 per 60 s per IP - a real opt-in is one submit,
// abuse cannot fill the demand list or drain auth/checkout).
// Fail-OPEN like mail: a Redis outage must not lose a consented
// lead; consent + dedupe bound the damage.
export const waitlistRateLimiter = createRateLimiter('waitlist', 10, 60000)

export default rateLimiter
