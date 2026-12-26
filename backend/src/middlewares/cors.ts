import cors from 'cors'
import * as helper from '../utils/helper'
import * as env from '../config/env.config'

/**
 * Parse BC_CORS_EXTRA_ORIGINS: comma-separated exact origins.
 * Entries must be a bare http(s) origin (scheme + host[:port], no
 * path/query/wildcard); anything else is dropped, never widened.
 * Trailing slashes are trimmed to match the whitelist comparison.
 */
export const parseExtraOrigins = (raw: string | undefined): string[] => {
  if (!raw) {
    return []
  }
  const origins: string[] = []
  for (const part of raw.split(',')) {
    const origin = helper.trimEnd(part.trim(), '/')
    if (!origin || origin.includes('*')) {
      continue
    }
    try {
      const url = new URL(origin)
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search || url.hash) {
        continue
      }
      if (!origins.includes(origin)) {
        origins.push(origin)
      }
    } catch {
      // Not a URL - dropped, exact-match whitelist stays closed.
    }
  }
  return origins
}

const whitelist = [
  helper.trimEnd(env.ADMIN_HOST, '/'),
  helper.trimEnd(env.FRONTEND_HOST, '/'),
  ...parseExtraOrigins(env.CORS_EXTRA_ORIGINS),
]

export const isOriginAllowed = (origin: string | undefined): boolean => !origin || whitelist.indexOf(helper.trimEnd(origin, '/')) !== -1

/**
 * CORS configuration.
 *
 * @type {cors.CorsOptions}
 */
const CORS_CONFIG: cors.CorsOptions = {
  origin(origin, callback) {
    if (isOriginAllowed(origin)) {
      callback(null, true)
    } else {
      // Unreachable in practice: the guard below denies foreign origins
      // first. Never raise here - an exception becomes a 500.
      callback(null, false)
    }
  },
  credentials: true,
  optionsSuccessStatus: 200, // some legacy browsers (IE11, various SmartTVs) choke on 204
}

/**
 * CORS middleware.
 *
 * @export
 * @returns {*}
 */
export default () => {
  const corsMiddleware = cors(CORS_CONFIG)
  return (req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
    // Owner decision F-SEC-4 (GA-P10-DECISIONS-01): a request from a
    // non-whitelisted origin is a clean 403 denial, not a 500 server
    // error (the previous origin-callback exception both produced the
    // 500 and polluted error monitoring). Requests without an Origin
    // header (API clients, tests) are unaffected.
    const origin = req.headers.origin
    if (origin && !isOriginAllowed(origin)) {
      res.sendStatus(403)
      return
    }
    corsMiddleware(req, res, next)
  }
}
