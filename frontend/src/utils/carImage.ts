/**
 * R33 (gap-hunt #2) — car photo derivative URLs.
 *
 * The stored car image filename names the PRIVATE original; the
 * public store only carries bounded WebP derivatives
 * (`<base>_w320.webp` / `_w640` / `_w1280`, generated on upload by
 * backend/src/utils/carImageDerivatives.ts — keep widths in sync).
 * Cards render the 640w derivative with a srcset so phones fetch
 * 320w and large screens 1280w instead of the multi-MB original.
 * `originalUrl` is only a pre-backfill fallback for legacy rows
 * whose derivatives do not exist yet (SafeImage swaps to it on
 * error); after the backfill the original is private and the
 * fallback simply never fires.
 */

export const CAR_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 1280] as const

const join = (cdnCars: string, filename: string): string =>
  `${cdnCars.replace(/\/+$/, '')}/${filename}`

export const carImageDerivativeFilename = (filename: string, width: number): string => {
  const dot = filename.lastIndexOf('.')
  const base = dot > 0 ? filename.slice(0, dot) : filename
  return `${base}_w${width}.webp`
}

export interface CarImageUrls {
  src: string
  srcSet: string
  originalUrl: string
}

export const carImageUrls = (cdnCars: string, image: string | null | undefined): CarImageUrls | undefined => {
  if (!image) {
    return undefined
  }
  return {
    src: join(cdnCars, carImageDerivativeFilename(image, 640)),
    srcSet: CAR_IMAGE_DERIVATIVE_WIDTHS
      .map((width) => `${join(cdnCars, carImageDerivativeFilename(image, width))} ${width}w`)
      .join(', '),
    originalUrl: join(cdnCars, image),
  }
}
