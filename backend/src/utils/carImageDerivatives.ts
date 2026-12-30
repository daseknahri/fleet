import asyncFs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/**
 * R33 (gap-hunt #2) — car photo derivatives.
 * R34 (gap-hunt #1) — the same pipeline for avatar + location
 * photos, the other two public image stores.
 *
 * A phone photo uploaded as a car cover/gallery image, a user /
 * supplier avatar or a location image used to be stored once, at
 * full size, in the PUBLIC store and served as-is to every
 * storefront visitor (multi-MB cards, EXIF/GPS metadata included).
 * Now, for all three kinds:
 *  - the original is preserved byte-identical in a PRIVATE sibling
 *    store (env.CDN_CARS_PRIVATE / CDN_USERS_PRIVATE /
 *    CDN_LOCATIONS_PRIVATE, never served statically);
 *  - bounded WebP derivatives (quality 80, EXIF rotation applied,
 *    metadata stripped by sharp's default) are written to the
 *    public store and are the only public files — car 320/640/1280w
 *    (card + detail), avatar 96/192/384w (largest avatar slot is
 *    170 CSS px, supplier logo 60px), location 320/640/960w
 *    (346px carousel card, admin preview);
 *  - decode is bounded (limitInputPixels) so a decompression-bomb
 *    image cannot exhaust memory, and resize never enlarges.
 * Derivative filenames derive deterministically from the stored
 * original filename (`<base>_w<width>.webp`), so the frontend
 * srcset needs no schema change and legacy rows work after the
 * backfill scripts (backend/scripts/backfill-car-image-derivatives.mjs,
 * backend/scripts/backfill-public-image-derivatives.mjs) have run.
 * Keep widths/quality in sync with those scripts and with
 * frontend/src/utils/carImage.ts + publicImage.ts (and the admin /
 * mobile copies).
 */

// No libvips file cache: derivative generation is one-shot per
// upload, and a cached handle would block deleting/replacing the
// file on Windows and pin memory between uploads.
sharp.cache(false)

export const CAR_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 1280] as const
export const AVATAR_IMAGE_DERIVATIVE_WIDTHS = [96, 192, 384] as const
export const LOCATION_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 960] as const
export const CAR_IMAGE_DERIVATIVE_QUALITY = 80
export const CAR_IMAGE_MAX_INPUT_PIXELS = 40_000_000

/**
 * Shared default avatars installed by setup (seeded accounts point
 * at them). They are not owned by any one user: replacing or
 * purging a user whose avatar is a default must not delete the
 * shared original/derivatives for everyone else.
 */
export const DEFAULT_AVATAR_FILENAMES = ['avatar.jpg', 'customer.png', 'supplier.png'] as const

const derivativeRe = (widths: readonly number[]): RegExp =>
  new RegExp(`_w(${widths.join('|')})\\.webp$`, 'i')

export const isCarImageDerivativeFilename = (filename: string): boolean =>
  derivativeRe(CAR_IMAGE_DERIVATIVE_WIDTHS).test(filename)

export const isAvatarImageDerivativeFilename = (filename: string): boolean =>
  derivativeRe(AVATAR_IMAGE_DERIVATIVE_WIDTHS).test(filename)

export const isLocationImageDerivativeFilename = (filename: string): boolean =>
  derivativeRe(LOCATION_IMAGE_DERIVATIVE_WIDTHS).test(filename)

export const imageDerivativeFilename = (filename: string, width: number): string => {
  const ext = path.extname(filename)
  const base = ext ? filename.slice(0, -ext.length) : filename
  return `${base}_w${width}.webp`
}

export const carImageDerivativeFilename = imageDerivativeFilename

const derivativeFilenames = (filename: string, widths: readonly number[]): string[] =>
  widths.map((width) => imageDerivativeFilename(filename, width))

export const carImageDerivativeFilenames = (filename: string): string[] =>
  derivativeFilenames(filename, CAR_IMAGE_DERIVATIVE_WIDTHS)

/**
 * Every stored path one public image owns: the private original, a
 * legacy public original (pre-derivative rows / not-yet-backfilled),
 * and the public derivatives. Deletion paths use this so no orphan
 * derivative or original survives a purge.
 */
export const imageStoredPaths = (
  publicDir: string,
  privateDir: string,
  filename: string,
  widths: readonly number[],
): string[] => {
  // Stored filenames are server-generated basenames; anything else
  // (a poisoned legacy row) owns no deletable path.
  if (!filename || filename !== path.basename(filename)) {
    return []
  }
  return [
    path.join(privateDir, filename),
    path.join(publicDir, filename),
    ...derivativeFilenames(filename, widths).map((name) => path.join(publicDir, name)),
  ]
}

export const carImageStoredPaths = (publicDir: string, privateDir: string, filename: string): string[] =>
  imageStoredPaths(publicDir, privateDir, filename, CAR_IMAGE_DERIVATIVE_WIDTHS)

export const avatarImageStoredPaths = (publicDir: string, privateDir: string, filename: string): string[] =>
  (DEFAULT_AVATAR_FILENAMES as readonly string[]).includes(filename)
    ? []
    : imageStoredPaths(publicDir, privateDir, filename, AVATAR_IMAGE_DERIVATIVE_WIDTHS)

export const locationImageStoredPaths = (publicDir: string, privateDir: string, filename: string): string[] =>
  imageStoredPaths(publicDir, privateDir, filename, LOCATION_IMAGE_DERIVATIVE_WIDTHS)

const removeStoredPaths = async (files: string[]): Promise<void> => {
  for (const file of files) {
    try {
      await asyncFs.unlink(file)
    } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') {
        throw err
      }
    }
  }
}

export const removeCarImageFiles = async (publicDir: string, privateDir: string, filename: string): Promise<void> =>
  removeStoredPaths(carImageStoredPaths(publicDir, privateDir, filename))

export const removeAvatarImageFiles = async (publicDir: string, privateDir: string, filename: string): Promise<void> =>
  removeStoredPaths(avatarImageStoredPaths(publicDir, privateDir, filename))

export const removeLocationImageFiles = async (publicDir: string, privateDir: string, filename: string): Promise<void> =>
  removeStoredPaths(locationImageStoredPaths(publicDir, privateDir, filename))

/**
 * Bounded decode check for an upload that has not been referenced
 * yet (temp doors): a corrupt or over-limit image throws here so
 * the caller answers 400 before anything is stored or referenced.
 */
export const assertDecodableImage = async (input: string | Buffer): Promise<void> => {
  const metadata = await sharp(input, { limitInputPixels: CAR_IMAGE_MAX_INPUT_PIXELS }).metadata()
  if (!metadata.width || !metadata.height) {
    throw new Error('[carImageDerivatives] unreadable image')
  }
}

/**
 * Generate the bounded WebP derivatives for one original into the
 * public store. Writes are tmp+rename so a reader never sees a
 * half-written file under its immutable URL. Throws on a corrupt
 * or over-limit image; callers decide whether that fails the
 * upload (new uploads: yes, before anything is referenced). A
 * failure part-way removes the derivatives already written, so a
 * rejected upload leaves no orphan public file.
 */
export const generateImageDerivatives = async (
  originalPath: string,
  publicDir: string,
  filename: string,
  widths: readonly number[],
): Promise<string[]> => {
  await asyncFs.mkdir(publicDir, { recursive: true })
  // Metadata first: a corrupt/oversize original fails here, before
  // any derivative file is written.
  await assertDecodableImage(originalPath)
  const written: string[] = []
  try {
    for (const width of widths) {
      const name = imageDerivativeFilename(filename, width)
      const target = path.join(publicDir, name)
      const tmp = `${target}.tmp-${process.pid}-${width}`
      try {
        await sharp(originalPath, { limitInputPixels: CAR_IMAGE_MAX_INPUT_PIXELS })
          .rotate()
          .resize({ width, withoutEnlargement: true })
          .webp({ quality: CAR_IMAGE_DERIVATIVE_QUALITY })
          .toFile(tmp)
        await asyncFs.rename(tmp, target)
      } catch (err) {
        await asyncFs.unlink(tmp).catch(() => undefined)
        throw err
      }
      written.push(name)
    }
  } catch (err) {
    for (const name of written) {
      await asyncFs.unlink(path.join(publicDir, name)).catch(() => undefined)
    }
    throw err
  }
  return written
}

export const generateCarImageDerivatives = async (
  originalPath: string,
  publicDir: string,
  filename: string,
): Promise<string[]> => generateImageDerivatives(originalPath, publicDir, filename, CAR_IMAGE_DERIVATIVE_WIDTHS)

export const generateAvatarImageDerivatives = async (
  originalPath: string,
  publicDir: string,
  filename: string,
): Promise<string[]> => generateImageDerivatives(originalPath, publicDir, filename, AVATAR_IMAGE_DERIVATIVE_WIDTHS)

export const generateLocationImageDerivatives = async (
  originalPath: string,
  publicDir: string,
  filename: string,
): Promise<string[]> => generateImageDerivatives(originalPath, publicDir, filename, LOCATION_IMAGE_DERIVATIVE_WIDTHS)
