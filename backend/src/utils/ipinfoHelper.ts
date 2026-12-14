import { Request } from 'express'
import { http } from './httpClient'
import * as env from '../config/env.config'
import * as logger from './logger'

const DEFAULT_COUNTRY = env.IPINFO_DEFAULT_COUNTRY

// R13-SEC-09 — per-IP country cache: the endpoint is unauthenticated,
// so every lookup must not reach ipinfo.io. A cached country is good
// for 24 h (country-by-IP rarely changes); the map is bounded and
// evicts the oldest entry first. The fallback default is cached too —
// a lookup that fails (bad IP, ipinfo down) costs nothing to repeat.
const COUNTRY_CODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const COUNTRY_CODE_CACHE_MAX_ENTRIES = 10000
const countryCodeCache = new Map<string, { country: string, expiresAt: number }>()

/**
 * Clear the country-code cache (tests).
 *
 * @returns {void}
 */
export const clearCountryCodeCache = (): void => {
  countryCodeCache.clear()
}

/**
 * Returns client IP/
 *
 * @param {Request} req
 * @returns {string}
 */
export const getClientIp = (req: Request): string => {
  const forwarded = req.headers['x-forwarded-for'] as string
  let ip = ''

  if (forwarded) {
    ip = forwarded.split(',')[0].trim() // First IP in the list (original client IP)
  } else {
    ip = req.socket.remoteAddress || '' // Fallback to remote address
  }

  // Normalize IPv6-mapped IPv4 addresses
  return ip.startsWith('::ffff:') ? ip.substring(7) : ip
}

/**
 * Return ISO 2 country code from IP.
 *
 * @async
 * @param {string} ip
 * @returns {Promise<string | null>}
 */
export const getCountryCode = async (ip: string): Promise<string> => {
  const cached = countryCodeCache.get(ip)
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      return cached.country
    }
    countryCodeCache.delete(ip)
  }

  let country: string
  let ipinfoURI = `https://ipinfo.io/${ip}/json`
  if (env.IPINFO_API_KEY && env.IPINFO_API_KEY !== 'IPINFO_API_KEY') {
    ipinfoURI = `https://ipinfo.io/${ip}/json?token=${env.IPINFO_API_KEY}`
  }
  try {
    const response = await http.get(ipinfoURI)
    country = (response.data.country as string || DEFAULT_COUNTRY).toUpperCase()
  } catch (error) {
    logger.error('Error fetching country code:', error)
    country = DEFAULT_COUNTRY
  }

  if (countryCodeCache.size >= COUNTRY_CODE_CACHE_MAX_ENTRIES) {
    // Map preserves insertion order: the first key is the oldest entry.
    const oldest = countryCodeCache.keys().next()
    if (!oldest.done) {
      countryCodeCache.delete(oldest.value)
    }
  }
  countryCodeCache.set(ip, { country, expiresAt: Date.now() + COUNTRY_CODE_CACHE_TTL_MS })
  return country
}
