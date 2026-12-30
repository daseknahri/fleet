/**
 * R33 (gap-hunt #2) — car photo derivative URLs.
 *
 * The stored car image filename names the PRIVATE original; the
 * public store only carries bounded WebP derivatives
 * (`<base>_w320.webp` / `_w640` / `_w1280`, generated on upload by
 * backend/src/utils/carImageDerivatives.ts — keep widths in sync).
 * Mobile cards render the 640w derivative instead of the multi-MB
 * original (srcSet is unused on React Native).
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
