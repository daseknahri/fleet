/**
 * R33 (gap-hunt #5) - frontend/admin error reporting, dark by default.
 *
 * The backend reports to Sentry with scrubbing
 * (backend/src/monitoring/instrument.ts); the two SPAs reported
 * nowhere, so a storefront checkout crash or an admin white-screen
 * produced no signal at all. This core wires the same Sentry
 * project shape into both SPAs WITHOUT a new dependency: a Sentry
 * DSN is just an ingest endpoint, so the envelope is built and
 * POSTed directly. That keeps the copy-per-client bundle free of
 * an SDK that would ship (and phone home) even on copies that
 * never enable reporting.
 *
 * Dark contract: no DSN, an empty DSN, a placeholder DSN or a
 * malformed DSN means NO reporter, NO global handlers and NO
 * network call - the app behaves exactly as before. A DSN is
 * supplied per surface at build time
 * (VITE_BC_SENTRY_DSN_FRONTEND / VITE_BC_SENTRY_DSN_ADMIN, empty
 * in the provision pack) and only then do events leave the
 * browser. The DSN value itself is never logged.
 *
 * Scrubbing posture matches the backend: no form values, no
 * user identity, request URL query/hash dropped entirely, and
 * capability-token path segments (/sign/<token>,
 * /inspect/<token>, activation/reset tokens) redacted before
 * anything is sent. Error text is run through the same
 * email/bearer/JWT/token redaction.
 *
 * This file is duplicated verbatim in frontend/ and admin/
 * (separate packages, no shared SPA code); the R33 Jest suite
 * imports both copies and pins identical behaviour.
 */

export type ErrorSurface = 'frontend' | 'admin'

export interface ParsedSentryDsn {
  /** Envelope ingest endpoint derived from the DSN. */
  endpoint: string
  publicKey: string
  projectId: string
  /** The DSN as supplied (trimmed), for the envelope header. */
  dsn: string
}

const PLACEHOLDER_RE = /replace|placeholder|todo|your[_-]?dsn|example|change[_-]?me/i

/**
 * Parse a Sentry DSN (https://<publicKey>@<host>[:port]/<projectId>).
 * Returns null for anything that is not a usable DSN - empty,
 * placeholder or malformed input is the dark/no-op state, never
 * a boot error.
 */
export const parseSentryDsn = (raw: string | undefined | null): ParsedSentryDsn | null => {
  const dsn = String(raw ?? '').trim()
  if (!dsn || PLACEHOLDER_RE.test(dsn)) {
    return null
  }
  let url: URL
  try {
    url = new URL(dsn)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null
  }
  const publicKey = decodeURIComponent(url.username || '')
  const projectId = url.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
  if (!publicKey || !/^\d+$/.test(projectId)) {
    return null
  }
  // Self-hosted Sentry may sit under a path prefix before the
  // project id; the envelope endpoint keeps that prefix.
  const segments = url.pathname.split('/').filter(Boolean)
  const prefix = segments.slice(0, -1).join('/')
  const endpoint = `${url.protocol}//${url.host}${prefix ? `/${prefix}` : ''}/api/${projectId}/envelope/`
  return { endpoint, publicKey, projectId, dsn }
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
// key=value / key: value secrets in free text (token=..., password: ...)
const SECRET_KV_RE = /\b(token|password|passwd|secret|api[_-]?key|authorization|cookie|session|otp|code)\b(\s*[:=]\s*)[^\s,;'"&]+/gi
// Capability-token routes: the segment after these prefixes IS a credential.
const TOKEN_PATH_RE = /\/(sign|inspect|activate|reset-password|checkout-session)\/[^\s/?#'"<>]+/gi
// Long opaque blobs (hex / base64url) that are not ordinary words.
const OPAQUE_RE = /\b[A-Za-z0-9_-]{40,}\b/g

/** Redact secrets/PII from free text before it leaves the browser. */
export const scrubErrorText = (value: unknown): string => String(value ?? '')
  .replace(TOKEN_PATH_RE, '/$1/[redacted]')
  .replace(EMAIL_RE, '[email]')
  .replace(BEARER_RE, 'Bearer [redacted]')
  .replace(JWT_RE, '[jwt]')
  .replace(SECRET_KV_RE, '$1$2[redacted]')
  .replace(OPAQUE_RE, '[redacted]')

/**
 * Scrub a page URL for an event: origin + pathname only (query
 * and hash dropped - they carry booking ids, guest tokens and
 * ?l= state), capability-token segments redacted.
 */
export const scrubErrorUrl = (raw: string | undefined | null): string => {
  const text = String(raw ?? '').trim()
  if (!text) {
    return ''
  }
  try {
    const url = new URL(text)
    return `${url.origin}${scrubErrorText(url.pathname)}`
  } catch {
    return scrubErrorText(text.split(/[?#]/)[0])
  }
}

/** Route tag for an event: scrubbed pathname, no query. */
export const scrubErrorRoute = (raw: string | undefined | null): string => {
  const url = scrubErrorUrl(raw)
  if (!url) {
    return ''
  }
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

interface StackFrame {
  filename: string
  function?: string
  lineno?: number
  colno?: number
}

/** Best-effort stack frames; filenames scrubbed like URLs. */
export const parseStackFrames = (stack: string | undefined): StackFrame[] => {
  if (!stack) {
    return []
  }
  const frames: StackFrame[] = []
  for (const line of String(stack).split('\n').slice(0, 30)) {
    const match = line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/)
      || line.match(/^\s*(?:(.+?)@)?(.+?):(\d+):(\d+)\s*$/)
    if (match) {
      frames.push({
        filename: scrubErrorUrl(match[2]),
        ...(match[1] ? { function: scrubErrorText(match[1]).slice(0, 120) } : {}),
        lineno: Number(match[3]),
        colno: Number(match[4]),
      })
    }
  }
  // Sentry expects oldest-first.
  return frames.reverse()
}

export interface ErrorEventInput {
  surface: ErrorSurface
  error: unknown
  /** Page URL at capture time (scrubbed before send). */
  url?: string
  /** Extra context label, e.g. React component stack (scrubbed, truncated). */
  context?: string
  environment?: string
  /** ISO timestamp; defaults to now. */
  timestamp?: string
  /** 32-hex event id; generated when absent. */
  eventId?: string
}

const newEventId = (): string => {
  const bytes = new Uint8Array(16)
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const errorNameAndMessage = (error: unknown): { type: string, value: string, stack?: string } => {
  if (error instanceof Error) {
    return {
      type: scrubErrorText(error.name || 'Error').slice(0, 120),
      value: scrubErrorText(error.message || String(error)).slice(0, 1000),
      stack: error.stack,
    }
  }
  return { type: 'Error', value: scrubErrorText(error).slice(0, 1000) }
}

/**
 * Build one Sentry envelope (header + event item) for an error.
 * Pure: no network, no globals beyond id/timestamp defaults.
 */
export const buildSentryEnvelope = (
  parsed: ParsedSentryDsn,
  input: ErrorEventInput,
): { endpoint: string, body: string, eventId: string } => {
  const eventId = /^[0-9a-f]{32}$/i.test(input.eventId || '') ? String(input.eventId).toLowerCase() : newEventId()
  const timestamp = input.timestamp || new Date().toISOString()
  const { type, value, stack } = errorNameAndMessage(input.error)
  const frames = parseStackFrames(stack)
  const route = scrubErrorRoute(input.url)
  const event: Record<string, unknown> = {
    event_id: eventId,
    timestamp,
    platform: 'javascript',
    level: 'error',
    logger: `ga-${input.surface}`,
    environment: input.environment || 'production',
    tags: { surface: input.surface, ...(route ? { route } : {}) },
    exception: {
      values: [{
        type,
        value,
        ...(frames.length ? { stacktrace: { frames } } : {}),
      }],
    },
    ...(input.url ? { request: { url: scrubErrorUrl(input.url), method: 'GET' } } : {}),
    ...(input.context
      ? { extra: { context: scrubErrorText(input.context).slice(0, 2000) } }
      : {}),
  }
  const body = [
    JSON.stringify({ event_id: eventId, dsn: parsed.dsn, sent_at: timestamp }),
    JSON.stringify({ type: 'event', content_type: 'application/json' }),
    JSON.stringify(event),
    '',
  ].join('\n')
  return { endpoint: parsed.endpoint, body, eventId }
}

export type ErrorFetch = (url: string, init: {
  method: string
  headers: Record<string, string>
  body: string
  keepalive?: boolean
  credentials?: string
  mode?: string
}) => Promise<unknown>

export interface ErrorReporter {
  readonly enabled: boolean
  readonly surface: ErrorSurface
  capture: (error: unknown, context?: string) => Promise<boolean>
}

export interface ErrorReporterOptions {
  dsn?: string | null
  surface: ErrorSurface
  fetchFn?: ErrorFetch
  getUrl?: () => string
  environment?: string
  /** Hard cap per page session; a crash loop must not flood ingest. */
  maxEvents?: number
}

/**
 * Create a reporter. Dark (no/invalid DSN) reporters capture
 * nothing and never call fetch. Enabled reporters POST one
 * scrubbed envelope per capture, swallow every transport
 * failure, and stop after maxEvents (default 20) per session.
 */
export const createErrorReporter = (options: ErrorReporterOptions): ErrorReporter => {
  const parsed = parseSentryDsn(options.dsn)
  const maxEvents = options.maxEvents ?? 20
  let sent = 0
  return {
    enabled: parsed !== null,
    surface: options.surface,
    capture: async (error: unknown, context?: string): Promise<boolean> => {
      if (!parsed || sent >= maxEvents) {
        return false
      }
      const fetchFn = options.fetchFn
        || (typeof fetch !== 'undefined' ? (fetch as unknown as ErrorFetch) : undefined)
      if (!fetchFn) {
        return false
      }
      sent += 1
      try {
        const envelope = buildSentryEnvelope(parsed, {
          surface: options.surface,
          error,
          url: options.getUrl ? options.getUrl() : undefined,
          context,
          environment: options.environment,
        })
        await fetchFn(envelope.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=ga-${options.surface}/1.0`,
          },
          body: envelope.body,
          keepalive: true,
          credentials: 'omit',
          mode: 'cors',
        })
        return true
      } catch {
        // Reporting must never break the app it observes.
        return false
      }
    },
  }
}

interface GlobalErrorTarget {
  addEventListener: (type: string, listener: (event: never) => void) => void
  removeEventListener: (type: string, listener: (event: never) => void) => void
}

/**
 * Install window error / unhandledrejection handlers. A dark
 * reporter installs NOTHING (returns a no-op uninstall), so a
 * copy without a DSN keeps the exact pre-R33 global state.
 */
export const installGlobalErrorHandlers = (
  reporter: ErrorReporter,
  target?: GlobalErrorTarget,
): (() => void) => {
  if (!reporter.enabled) {
    return () => undefined
  }
  const host = target || (typeof window !== 'undefined' ? (window as unknown as GlobalErrorTarget) : undefined)
  if (!host) {
    return () => undefined
  }
  const onError = (event: { error?: unknown, message?: string }) => {
    void reporter.capture(event.error || new Error(event.message || 'window error'))
  }
  const onRejection = (event: { reason?: unknown }) => {
    void reporter.capture(event.reason || new Error('unhandled rejection'))
  }
  host.addEventListener('error', onError as (event: never) => void)
  host.addEventListener('unhandledrejection', onRejection as (event: never) => void)
  return () => {
    host.removeEventListener('error', onError as (event: never) => void)
    host.removeEventListener('unhandledrejection', onRejection as (event: never) => void)
  }
}
