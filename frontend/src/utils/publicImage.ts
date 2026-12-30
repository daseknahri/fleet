/**
 * R34 (gap-hunt #1) — avatar + location photo derivative URLs.
 *
 * The stored avatar / location-image filename names the PRIVATE
 * original; the public store only carries bounded WebP derivatives
 * (avatar `<base>_w96.webp` / `_w192` / `_w384`, location `_w320` /
 * `_w640` / `_w960`, generated on upload by
 * backend/src/utils/carImageDerivatives.ts — keep widths in sync).
 * Avatars render the 192w derivative with a srcset (largest slot
 * 170 CSS px, supplier logo 60px); location cards render 640w
 * (346px carousel card). `originalUrl` is only a pre-backfill
 * fallback for legacy rows whose derivatives do not exist yet;
 * after the backfill the original is private and the fallback
 * simply never fires. External (http/https) avatars pass through.
 */

export const AVATAR_IMAGE_DERIVATIVE_WIDTHS = [96, 192, 384] as const
export const LOCATION_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 960] as const

const join = (cdn: string, filename: string): string =>
  `${cdn.replace(/\/+$/, '')}/${filename}`

export const publicImageDerivativeFilename = (filename: string, width: number): string => {
  const dot = filename.lastIndexOf('.')
  const base = dot > 0 ? filename.slice(0, dot) : filename
  return `${base}_w${width}.webp`
}

export interface PublicImageUrls {
  src: string
  srcSet?: string
  originalUrl: string
}

const derivativeUrls = (
  cdn: string,
  image: string | null | undefined,
  widths: readonly number[],
  defaultWidth: number,
): PublicImageUrls | undefined => {
  if (!image) {
    return undefined
  }
  if (image.startsWith('https://') || image.startsWith('http://')) {
    return { src: image, originalUrl: image }
  }
  return {
    src: join(cdn, publicImageDerivativeFilename(image, defaultWidth)),
    srcSet: widths
      .map((width) => `${join(cdn, publicImageDerivativeFilename(image, width))} ${width}w`)
      .join(', '),
    originalUrl: join(cdn, image),
  }
}

export const avatarImageUrls = (
  cdnUsers: string,
  avatar: string | null | undefined,
): PublicImageUrls | undefined => derivativeUrls(cdnUsers, avatar, AVATAR_IMAGE_DERIVATIVE_WIDTHS, 192)

export const locationImageUrls = (
  cdnLocations: string,
  image: string | null | undefined,
): PublicImageUrls | undefined => derivativeUrls(cdnLocations, image, LOCATION_IMAGE_DERIVATIVE_WIDTHS, 640)
