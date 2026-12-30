import asyncFs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/**
 * R33 (gap-hunt #2) â€” car photo derivatives.
 *
 * A phone photo uploaded as a car cover/gallery image used to be
 * stored once, at full size, in the PUBLIC cars store and served
 * as-is to every storefront visitor (multi-MB cards, EXIF/GPS
 * metadata included). Now:
 *  - the original is preserved byte-identical in the PRIVATE cars
 *    store (env.CDN_CARS_PRIVATE, never served statically);
 *  - bounded WebP derivatives (320/640/1280w, quality 80, EXIF
 *    rotation applied, metadata stripped by sharp's default) are
 *    written to the public store and are the only public files;
 *  - decode is bounded (limitInputPixels) so a decompression-bomb
 *    image cannot exhaust memory, and resize never enlarges.
 * Derivative filenames derive deterministically from the stored
 * original filename (`<base>_w<width>.webp`), so the frontend
 * srcset needs no schema change and legacy rows work after the
 * backfill script (backend/scripts/backfill-car-image-derivatives.mjs)
 * has run. Keep widths/quality in sync with that script and with
 * frontend/src/utils/carImage.ts + admin/src/utils/carImage.ts.
 */

// No libvips file cache: derivative generation is one-shot per
// upload, and a cached handle would block deleting/replacing the
// file on Windows and pin memory between uploads.
sharp.cache(false)

export const CAR_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 1280] as const
export const CAR_IMAGE_DERIVATIVE_QUALITY = 80
export const CAR_IMAGE_MAX_INPUT_PIXELS = 40_000_000

const DERIVATIVE_RE = /_w(320|640|1280)\.webp$/i

export const isCarImageDerivativeFilename = (filename: string): boolean => DERIVATIVE_RE.test(filename)

export const carImageDerivativeFilename = (filename: string, width: number): string => {
  const ext = path.extname(filename)
  const base = ext ? filename.slice(0, -ext.length) : filename
  return `${base}_w${width}.webp`
}

export const carImageDerivativeFilenames = (filename: string): string[] =>
  CAR_IMAGE_DERIVATIVE_WIDTHS.map((width) => carImageDerivativeFilename(filename, width))

/**
 * Every stored path one car image owns: the private original, a
 * legacy public original (pre-R33 rows / not-yet-backfilled), and
 * the public derivatives. Deletion paths use this so no orphan
 * derivative or original survives a purge.
 */
export const carImageStoredPaths = (publicDir: string, privateDir: string, filename: string): string[] => {
  // Stored filenames are server-generated basenames; anything else
  // (a poisoned legacy row) owns no deletable path.
  if (!filename || filename !== path.basename(filename)) {
    return []
  }
  return [
    path.join(privateDir, filename),
    path.join(publicDir, filename),
    ...carImageDerivativeFilenames(filename).map((name) => path.join(publicDir, name)),
  ]
}

export const removeCarImageFiles = async (publicDir: string, privateDir: string, filename: string): Promise<void> => {
  for (const file of carImageStoredPaths(publicDir, privateDir, filename)) {
    try {
      await asyncFs.unlink(file)
    } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') {
        throw err
      }
    }
  }
}

/**
 * Generate the bounded WebP derivatives for one original into the
 * public store. Writes are tmp+rename so a reader never sees a
 * half-written file under its immutable URL. Throws on a corrupt
 * or over-limit image; callers decide whether that fails the
 * upload (new uploads: yes, before anything is referenced).
 */
export const generateCarImageDerivatives = async (
  originalPath: string,
  publicDir: string,
  filename: string,
): Promise<string[]> => {
  await asyncFs.mkdir(publicDir, { recursive: true })
  // Metadata first: a corrupt/oversize original fails here, before
  // any derivative file is written.
  const metadata = await sharp(originalPath, { limitInputPixels: CAR_IMAGE_MAX_INPUT_PIXELS }).metadata()
  if (!metadata.width || !metadata.height) {
    throw new Error(`[carImageDerivatives] unreadable image ${filename}`)
  }
  const written: string[] = []
  for (const width of CAR_IMAGE_DERIVATIVE_WIDTHS) {
    const name = carImageDerivativeFilename(filename, width)
    const target = path.join(publicDir, name)
    const tmp = `${target}.tmp-${process.pid}-${width}`
    await sharp(originalPath, { limitInputPixels: CAR_IMAGE_MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: CAR_IMAGE_DERIVATIVE_QUALITY })
      .toFile(tmp)
    await asyncFs.rename(tmp, target)
    written.push(name)
  }
  return written
}
