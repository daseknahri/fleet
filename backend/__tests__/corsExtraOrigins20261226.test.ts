import { parseExtraOrigins, isOriginAllowed } from '../src/middlewares/cors'
import * as env from '../src/config/env.config'

// ZHO front (26 Dec 2026): BC_CORS_EXTRA_ORIGINS exact-match whitelist.
// BC_FRONTEND_HOST is NOT switched; the ZHO origin rides this list.
describe('parseExtraOrigins', () => {
  it('parses comma-separated exact origins and trims slashes/spaces', () => {
    expect(parseExtraOrigins('https://zholuxurycar.ibnbatoutaweb.com/, https://example.com'))
      .toEqual(['https://zholuxurycar.ibnbatoutaweb.com', 'https://example.com'])
  })

  it('empty/unset keeps old behaviour (no extra origins)', () => {
    expect(parseExtraOrigins('')).toEqual([])
    expect(parseExtraOrigins(undefined)).toEqual([])
  })

  it('drops wildcards, paths, queries and non-URLs - never widens', () => {
    expect(parseExtraOrigins('https://*.ibnbatoutaweb.com,https://x.com/path,https://x.com/?a=1,not-a-url,ftp://x.com'))
      .toEqual([])
  })

  it('dedupes', () => {
    expect(parseExtraOrigins('https://a.com,https://a.com/')).toEqual(['https://a.com'])
  })
})

describe('isOriginAllowed', () => {
  it('allows no-origin and the configured admin/frontend hosts', () => {
    expect(isOriginAllowed(undefined)).toBe(true)
    expect(isOriginAllowed(env.ADMIN_HOST)).toBe(true)
    expect(isOriginAllowed(env.FRONTEND_HOST)).toBe(true)
  })

  it('allows the ZHO origin when configured via BC_CORS_EXTRA_ORIGINS', () => {
    if (env.CORS_EXTRA_ORIGINS.includes('zholuxurycar')) {
      expect(isOriginAllowed('https://zholuxurycar.ibnbatoutaweb.com')).toBe(true)
    }
  })

  it('denies foreign and lookalike origins with 403 semantics (false)', () => {
    expect(isOriginAllowed('https://evil.example.com')).toBe(false)
    expect(isOriginAllowed('https://zholuxurycar.ibnbatoutaweb.com.evil.com')).toBe(false)
    expect(isOriginAllowed('http://zholuxurycar.ibnbatoutaweb.com')).toBe(false)
  })
})
