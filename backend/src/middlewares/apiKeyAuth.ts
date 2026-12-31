import type { Request, Response, NextFunction } from 'express'
import ApiKey from '../models/ApiKey'
import * as logger from '../utils/logger'
import {
  apiKeyPrefixOf,
  createKeyRateLimiter,
  verifyApiKeyHash,
  type ApiScope,
} from '../utils/outboundApi'

/**
 * R36 (gap-hunt #7) - outbound API key authentication.
 *
 * Header: `Authorization: Bearer ga_live_...` (or `X-API-Key`).
 * Lookup by prefix, constant-time hash compare, revoked/expired
 * keys answer the same 401 as unknown keys (no oracle for which
 * part failed). The agency scope comes from the key row itself -
 * a key can never name another agency. Per-key rate limit
 * (120/min default) with RateLimit headers; lastUsedAt is
 * stamped at most once a minute per key, fire-and-forget.
 */
declare module 'express-serve-static-core' {
  interface Request {
    apiKey?: { id: string, supplierId: string, scopes: ApiScope[] }
  }
}

const rateLimiter = createKeyRateLimiter(120, 60_000)
const lastStampByKey = new Map<string, number>()

const presentedKey = (req: Request): string => {
  const authorization = req.headers.authorization || ''
  if (authorization.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim()
  }
  const header = req.headers['x-api-key']
  return typeof header === 'string' ? header.trim() : ''
}

export const requireApiKey = (scope: ApiScope) => async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const key = presentedKey(req)
    const prefix = key ? apiKeyPrefixOf(key) : null
    if (!prefix) {
      res.status(401).json({ message: 'Invalid API key' })
      return
    }
    const row = await ApiKey.findOne({ prefix }).select('+keyHash')
    const now = new Date()
    if (!row
      || row.revokedAt
      || (row.expiresAt && row.expiresAt.getTime() <= now.getTime())
      || !verifyApiKeyHash(key, row.keyHash)) {
      res.status(401).json({ message: 'Invalid API key' })
      return
    }
    if (!row.scopes.includes(scope)) {
      res.status(403).json({ message: `API key lacks scope ${scope}` })
      return
    }
    const verdict = rateLimiter.check(row._id.toString())
    res.setHeader('RateLimit-Limit', 120)
    res.setHeader('RateLimit-Remaining', verdict.remaining)
    res.setHeader('RateLimit-Reset', Math.ceil(verdict.resetAt / 1000))
    if (!verdict.allowed) {
      res.status(429).json({ message: 'Too many requests, please try again later.' })
      return
    }
    req.apiKey = {
      id: row._id.toString(),
      supplierId: row.supplier.toString(),
      scopes: row.scopes,
    }
    const keyId = row._id.toString()
    if (now.getTime() - (lastStampByKey.get(keyId) || 0) > 60_000) {
      lastStampByKey.set(keyId, now.getTime())
      void ApiKey.updateOne({ _id: row._id }, { lastUsedAt: now }).catch((err) => {
        logger.error('[apiKeyAuth] lastUsedAt stamp failed', err)
      })
    }
    next()
  } catch (err) {
    logger.error('[apiKeyAuth] verification failed', err)
    res.status(401).json({ message: 'Invalid API key' })
  }
}
