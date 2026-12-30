#!/usr/bin/env node
/**
 * R33 (gap-hunt #2) — backfill car photo derivatives + privatize
 * originals for rows uploaded before derivatives existed.
 *
 * Usage (from backend/, where sharp is installed):
 *   node scripts/backfill-car-image-derivatives.mjs \
 *     --public-dir /var/www/cdn/cars \
 *     --private-dir /var/www/cdn/cars-private [--apply]
 *
 * DRY-RUN BY DEFAULT: without --apply nothing is written or moved;
 * the summary reports exactly what --apply would do. Run the
 * dry-run first, read the counts, then re-run with --apply.
 *
 * For every original found in the public dir (legacy rows) and in
 * the private dir (already privatized, derivatives maybe missing):
 *   1. generate any missing bounded WebP derivatives
 *      (320/640/1280w, quality 80 — keep in sync with
 *      src/utils/carImageDerivatives.ts) into the public dir;
 *   2. only then move a public original into the private dir
 *      (never overwriting an existing private original: a clash
 *      is reported and left untouched for a human).
 * Corrupt/oversize originals are reported and left in place; the
 * script still exits 0 for the rest, non-zero only on bad usage
 * or unreadable directories. Idempotent: a second --apply is a
 * no-op summary.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const WIDTHS = [320, 640, 1280]
const QUALITY = 80
const MAX_INPUT_PIXELS = 40_000_000
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tiff'])
const DERIVATIVE_RE = /_w(320|640|1280)\.webp$/i

const args = process.argv.slice(2)
const argValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const publicDir = argValue('--public-dir')
const privateDir = argValue('--private-dir')
const apply = args.includes('--apply')
if (!publicDir || !privateDir || args.some((a) => a.startsWith('--') && !['--public-dir', '--private-dir', '--apply'].includes(a))) {
  console.error('usage: backfill-car-image-derivatives.mjs --public-dir <cars> --private-dir <cars-private> [--apply]')
  process.exit(2)
}

const derivativeName = (filename, width) => {
  const ext = path.extname(filename)
  return `${ext ? filename.slice(0, -ext.length) : filename}_w${width}.webp`
}
const exists = async (file) => {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}
const listOriginals = async (dir) => {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') {
      return []
    }
    throw err
  }
  return entries
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()) && !DERIVATIVE_RE.test(e.name))
    .map((e) => e.name)
    .sort()
}

const summary = {
  mode: apply ? 'apply' : 'dry-run',
  publicDir,
  privateDir,
  originalsPublic: 0,
  originalsPrivate: 0,
  derivativesToCreate: 0,
  derivativesCreated: 0,
  originalsToPrivatize: 0,
  originalsPrivatized: 0,
  alreadyComplete: 0,
  clashes: [],
  failures: [],
}

const processOriginal = async (filename, fromDir, isPublic) => {
  const originalPath = path.join(fromDir, filename)
  const missing = []
  for (const width of WIDTHS) {
    if (!(await exists(path.join(publicDir, derivativeName(filename, width))))) {
      missing.push(width)
    }
  }
  const privateTarget = path.join(privateDir, filename)
  const clash = isPublic && (await exists(privateTarget))
  if (clash) {
    summary.clashes.push(filename)
  }
  if (missing.length === 0 && (!isPublic || clash)) {
    summary.alreadyComplete += 1
    return
  }
  summary.derivativesToCreate += missing.length
  if (isPublic && !clash) {
    summary.originalsToPrivatize += 1
  }
  if (!apply) {
    return
  }
  try {
    const metadata = await sharp(originalPath, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
    if (!metadata.width || !metadata.height) {
      throw new Error('unreadable image')
    }
    await fs.mkdir(publicDir, { recursive: true })
    for (const width of missing) {
      const target = path.join(publicDir, derivativeName(filename, width))
      const tmp = `${target}.tmp-${process.pid}-${width}`
      await sharp(originalPath, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: QUALITY })
        .toFile(tmp)
      await fs.rename(tmp, target)
      summary.derivativesCreated += 1
    }
    if (isPublic && !clash) {
      await fs.mkdir(privateDir, { recursive: true })
      await fs.rename(originalPath, privateTarget)
      summary.originalsPrivatized += 1
    }
  } catch (err) {
    summary.failures.push({ filename, error: String(err && err.message ? err.message : err) })
  }
}

const publicOriginals = await listOriginals(publicDir)
const privateOriginals = await listOriginals(privateDir)
summary.originalsPublic = publicOriginals.length
summary.originalsPrivate = privateOriginals.length
for (const filename of publicOriginals) {
  await processOriginal(filename, publicDir, true)
}
for (const filename of privateOriginals) {
  await processOriginal(filename, privateDir, false)
}
console.log(JSON.stringify(summary, null, 2))
