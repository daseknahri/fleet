import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * R36 (gap-hunt #7) - outbound API + webhooks primitives.
 *
 * API keys are shown ONCE at creation and stored only as a SHA-256
 * hash plus a short lookup prefix; the plaintext never touches the
 * database or a log line. Scopes are read-only first (cars /
 * bookings / clients summary): there is deliberately no write
 * scope in this lane.
 *
 * Webhook signing secrets follow the same rule: only the SHA-256
 * hash of the secret is stored, and that hash (hex) is the HMAC
 * key. The receiver, who holds the plaintext secret shown once at
 * endpoint creation, hashes it the same way to verify:
 *
 *   X-GA-Signature: t=<unix seconds>,v1=<hex hmac-sha256>
 *   v1 = HMAC_SHA256(key = sha256hex(secret), msg = t + '.' + body)
 *
 * So a database leak yields neither usable API keys nor the
 * ability to forge webhook signatures for a receiver who checks
 * against the plaintext secret... except that the stored hash IS
 * the signing key, so a leak does allow forging deliveries TO
 * that receiver. That is the standard trade-off of every
 * shared-secret webhook scheme whose server must sign; hashing
 * still protects the secret itself from reuse elsewhere, and
 * rotating the endpoint (delete + recreate) is the remedy.
 */

export const API_SCOPES = ['cars:read', 'bookings:read', 'clients:read'] as const
export type ApiScope = typeof API_SCOPES[number]

export const isApiScope = (value: unknown): value is ApiScope => (
  typeof value === 'string' && (API_SCOPES as readonly string[]).includes(value)
)

export const WEBHOOK_EVENTS = [
  'booking.created',
  'booking.confirmed',
  'booking.cancelled',
  'payment.recorded',
] as const
export type WebhookEvent = typeof WEBHOOK_EVENTS[number]

export const isWebhookEvent = (value: unknown): value is WebhookEvent => (
  typeof value === 'string' && (WEBHOOK_EVENTS as readonly string[]).includes(value)
)

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

const timingSafeHexEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB)
}

/**
 * Key shape: ga_live_<8-char prefix>_<43-char base64url secret>.
 * The prefix is the indexed lookup handle; the secret part is
 * 32 random bytes. Only sha256(whole key) is stored.
 */
export interface GeneratedApiKey {
  key: string
  prefix: string
  keyHash: string
}

export const generateApiKey = (): GeneratedApiKey => {
  const prefix = randomBytes(6).toString('base64url').slice(0, 8)
  const secret = randomBytes(32).toString('base64url')
  const key = `ga_live_${prefix}_${secret}`
  return { key, prefix, keyHash: sha256Hex(key) }
}

export const apiKeyPrefixOf = (key: string): string | null => {
  const match = /^ga_live_([A-Za-z0-9_-]{8})_[A-Za-z0-9_-]{20,}$/.exec(key.trim())
  return match ? match[1] : null
}

export const verifyApiKeyHash = (presentedKey: string, storedHash: string): boolean => (
  !!storedHash && timingSafeHexEqual(sha256Hex(presentedKey.trim()), storedHash)
)

export interface GeneratedWebhookSecret {
  secret: string
  secretHash: string
}

export const generateWebhookSecret = (): GeneratedWebhookSecret => {
  const secret = `whsec_${randomBytes(32).toString('base64url')}`
  return { secret, secretHash: sha256Hex(secret) }
}

export const signWebhookPayload = (
  secretHash: string,
  body: string,
  timestampSec: number,
): string => {
  const signature = createHmac('sha256', secretHash)
    .update(`${timestampSec}.${body}`)
    .digest('hex')
  return `t=${timestampSec},v1=${signature}`
}

/** Receiver-side verification, exported for tests and integrators. */
export const verifyWebhookSignature = (
  secret: string,
  body: string,
  header: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): boolean => {
  const parts = Object.fromEntries(
    header.split(',').map((part) => {
      const [name, ...rest] = part.trim().split('=')
      return [name, rest.join('=')]
    }),
  )
  const timestamp = Number.parseInt(parts.t || '', 10)
  if (!Number.isFinite(timestamp) || Math.abs(nowSec - timestamp) > toleranceSec) {
    return false
  }
  const expected = signWebhookPayload(sha256Hex(secret), body, timestamp)
  return timingSafeHexEqual(expected, `t=${timestamp},v1=${parts.v1 || ''}`)
}

/** Retry schedule: attempt 1 is immediate; these are the waits before attempts 2..6. */
export const WEBHOOK_BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000] as const
export const MAX_WEBHOOK_ATTEMPTS = WEBHOOK_BACKOFF_MS.length + 1

export const webhookBackoffMs = (failedAttempts: number): number => (
  WEBHOOK_BACKOFF_MS[Math.min(Math.max(failedAttempts - 1, 0), WEBHOOK_BACKOFF_MS.length - 1)]
)

/**
 * SSRF guard. A webhook URL is owner-supplied, but the server is
 * the one that connects to it, so it must never reach loopback,
 * private, link-local, multicast or documentation ranges - in
 * this deployment that includes the VPS metadata/link-local
 * space and every sibling container on a private network.
 * HTTPS only, no embedded credentials, no localhost/*.local/
 * *.internal names, and every DNS answer must be public.
 * Resolution is re-checked at delivery time (see
 * webhookDispatch); the residual DNS-rebinding window between
 * check and connect is documented there.
 */
const isPrivateIpv4 = (ip: string): boolean => {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true // unparsable reads as unsafe
  }
  const [a, b] = parts
  return a === 0 // 0.0.0.0/8 "this host"
    || a === 10 // private
    || a === 127 // loopback
    || (a === 169 && b === 254) // link-local (cloud metadata)
    || (a === 172 && b >= 16 && b <= 31) // private
    || (a === 192 && b === 168) // private
    || (a === 192 && b === 0) // 192.0.0.0/24 + 192.0.2.0/24 TEST-NET-1
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51) // TEST-NET-2
    || (a === 203 && b === 0) // TEST-NET-3
    || a >= 224 // multicast + reserved + broadcast
}

export const isPrivateIp = (ip: string): boolean => {
  const kind = isIP(ip)
  if (kind === 4) {
    return isPrivateIpv4(ip)
  }
  if (kind !== 6) {
    return true
  }
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') {
    return true
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
  if (mapped) {
    return isPrivateIpv4(mapped[1])
  }
  const firstHextet = Number.parseInt(lower.split(':')[0] || '0', 16)
  return (firstHextet & 0xffc0) === 0xfe80 // fe80::/10 link-local
    || (firstHextet & 0xfe00) === 0xfc00 // fc00::/7 unique-local
    || (firstHextet & 0xff00) === 0xff00 // ff00::/8 multicast
    || lower.startsWith('2001:db8:') // documentation
    || lower.startsWith('2001:0db8:')
}

export type WebhookUrlResolver = (hostname: string) => Promise<string[]>

const defaultResolver: WebhookUrlResolver = async (hostname) => {
  // Bounded: a hanging resolver must not hang endpoint creation
  // or a delivery attempt (observed on the test laptop).
  const answers = await Promise.race([
    lookup(hostname, { all: true, verbatim: true }),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('dns lookup timeout')), 5000).unref()
    }),
  ])
  return answers.map((answer) => answer.address)
}

export type WebhookUrlVerdict = { ok: true, url: string } | { ok: false, error: string }

export const validateWebhookUrl = async (
  raw: unknown,
  resolver: WebhookUrlResolver = defaultResolver,
): Promise<WebhookUrlVerdict> => {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'url is required' }
  }
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return { ok: false, error: 'url is not a valid URL' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'url must use https' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'url must not contain credentials' }
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!hostname
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')) {
    return { ok: false, error: 'url host is not a public host' }
  }
  if (isIP(hostname)) {
    return isPrivateIp(hostname)
      ? { ok: false, error: 'url host is a private or reserved IP address' }
      : { ok: true, url: parsed.toString() }
  }
  let addresses: string[]
  try {
    addresses = await resolver(hostname)
  } catch {
    return { ok: false, error: 'url host does not resolve' }
  }
  if (!addresses.length || addresses.some((address) => isPrivateIp(address))) {
    return { ok: false, error: 'url host resolves to a private or reserved IP address' }
  }
  return { ok: true, url: parsed.toString() }
}

/**
 * Per-key fixed-window rate limiter (in-process). The copy runs a
 * single backend instance, so in-process is exact today; if a
 * copy ever scales to several backends this becomes per-instance
 * and the effective limit multiplies - move it to Redis then
 * (the existing rateLimiter bucket shape) rather than guessing.
 */
export interface RateLimitVerdict {
  allowed: boolean
  remaining: number
  resetAt: number
}

export const createKeyRateLimiter = (
  limit = 120,
  windowMs = 60_000,
  nowFn: () => number = Date.now,
) => {
  const windows = new Map<string, { count: number, resetAt: number }>()
  return {
    check: (keyId: string): RateLimitVerdict => {
      const now = nowFn()
      let entry = windows.get(keyId)
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs }
        windows.set(keyId, entry)
      }
      entry.count += 1
      return {
        allowed: entry.count <= limit,
        remaining: Math.max(0, limit - entry.count),
        resetAt: entry.resetAt,
      }
    },
    reset: () => windows.clear(),
  }
}

/**
 * Summary mappers - ALLOWLISTS, not denylists. Masking respected
 * means the internal money/identity surface never leaves through
 * this door even though the owner granted the scope: no purchase
 * price, financing, insurance amounts/policy numbers, no RIB /
 * bank details, no CIN/passport/licence fields, no document URLs.
 * dailyPrice/deposit and booking price ARE included - they are
 * the commercial summary an accounting/CRM integration exists
 * for, granted explicitly by the owner who created the key.
 */
type Row = Record<string, unknown>

const idOf = (value: unknown): string | undefined => {
  if (!value) {
    return undefined
  }
  if (typeof value === 'object' && '_id' in (value as Row)) {
    return String((value as Row)._id)
  }
  return String(value)
}

const pick = (row: Row, fields: string[]): Row => {
  const out: Row = {}
  for (const field of fields) {
    if (row[field] !== undefined) {
      out[field] = row[field]
    }
  }
  return out
}

export const carSummary = (row: Row): Row => ({
  id: idOf(row._id),
  ...pick(row, [
    'name', 'make', 'model', 'year', 'type', 'available', 'operationalStatus',
    'dailyPrice', 'deposit', 'seats', 'gearbox', 'rating', 'ratingCount',
  ]),
  locationIds: Array.isArray(row.locations) ? row.locations.map((loc) => idOf(loc)) : undefined,
})

export const bookingSummary = (row: Row): Row => ({
  id: idOf(row._id),
  ...pick(row, ['reference', 'status', 'lifecycle', 'from', 'to', 'price', 'createdAt', 'updatedAt']),
  carId: idOf(row.car),
  driverId: idOf(row.driver),
})

export const clientSummary = (row: Row): Row => ({
  id: idOf(row._id),
  ...pick(row, ['fullName', 'email', 'phone', 'createdAt']),
})

export const paymentSummary = (row: Row): Row => ({
  id: idOf(row._id),
  ...pick(row, ['amount', 'currency', 'method', 'purpose', 'direction', 'status', 'date', 'reference']),
  bookingId: idOf(row.booking),
})
