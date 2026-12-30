import express from 'express'

/**
 * R33 (gap-hunt #2) — public CDN cache headers.
 *
 * Public media filenames are unique per upload (car id / user id +
 * timestamp + nanoid) and are never overwritten in place: a
 * replacement image gets a NEW filename. They are therefore safe
 * to cache immutably for a year, which the bare express.static
 * mounts did not do (maxAge 0: every card image revalidated on
 * every visit). Private stores (contracts, licences, documents,
 * car originals) are never mounted here.
 */
export const PUBLIC_CDN_CACHE_CONTROL = 'public, max-age=31536000, immutable'

export const publicCdnStatic = (dir: string) => express.static(dir, {
  index: false,
  dotfiles: 'deny',
  maxAge: '1y',
  immutable: true,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', PUBLIC_CDN_CACHE_CONTROL)
    res.setHeader('X-Content-Type-Options', 'nosniff')
  },
})
