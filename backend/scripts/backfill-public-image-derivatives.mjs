#!/usr/bin/env node
/**
 * R34 (gap-hunt #1) — backfill avatar + location image derivatives
 * and privatize originals for rows uploaded before derivatives
 * existed (the car-photo script is backfill-car-image-derivatives.mjs).
 *
 * Usage (from backend/, where sharp is installed):
 *   node scripts/backfill-public-image-derivatives.mjs \
 *     --users-public-dir /var/www/cdn/users \
 *     --users-private-dir /var/www/cdn/users-private \
 *     --locations-public-dir /var/www/cdn/locations \
 *     --locations-private-dir /var/www/cdn/locations-private [--apply]
 * Either pair may be given on its own; at least one complete pair
 * is required.
 *
 * DRY-RUN BY DEFAULT: without --apply nothing is written or moved;
 * the summary reports exactly what --apply would do. Run the
 * dry-run first, read the counts, then re-run with --apply.
 *
 * For every original found in a public dir (legacy rows) and in
 * its private dir (already privatized, derivatives maybe missing):
 *   1. generate any missing bounded WebP derivatives (avatar
 *      96/192/384w, location 320/640/960w, quality 80 — keep in
 *      sync with src/utils/carImageDerivatives.ts) into the
 *      public dir;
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

const QUALITY = 80
const MAX_INPUT_PIXELS = 40_000_000
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tiff'])

const KINDS = [
  {
    kind: 'avatar',
    widths: [96, 192, 384],
    publicArg: '--users-public-dir',
    privateArg: '--users-private-dir',
  },
  {
    kind: 'location',
    widths: [320, 640, 960],
    publicArg: '--locations-public-dir',
    privateArg: '--locations-private-dir',
  },
]

const args = process.argv.slice(2)
const argValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const apply = args.includes('--apply')
const knownArgs = ['--apply', ...KINDS.flatMap((k) => [k.publicArg, k.privateArg])]
const jobs = KINDS
  .map((k) => ({ ...k, publicDir: argValue(k.publicArg), privateDir: argValue(k.privateArg) }))
  .filter((k) => k.publicDir || k.privateDir)
if (
  jobs.length === 0
  || jobs.some((k) => !k.publicDir || !k.privateDir)
  || args.some((a) => a.startsWith('--') && !knownArgs.includes(a))
) {
  console.error('usage: backfill-public-image-derivatives.mjs [--users-public-dir <users> --users-private-dir <users-private>] [--locations-public-dir <locations> --locations-private-dir <locations-private>] [--apply]')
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
const listOriginals = async (dir, widths) => {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') {
      return []
    }
    throw err
  }
  const derivativeRe = new RegExp(`_w(${widths.join('|')})\\.webp$`, 'i')
  return entries
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()) && !derivativeRe.test(e.name))
    .map((e) => e.name)
    .sort()
}

const summary = {
  mode: apply ? 'apply' : 'dry-run',
  kinds: {},
}

const processKind = async (job) => {
  const { widths, publicDir, privateDir } = job
  const kindSummary = {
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
  summary.kinds[job.kind] = kindSummary

  const processOriginal = async (filename, fromDir, isPublic) => {
    const originalPath = path.join(fromDir, filename)
    const missing = []
    for (const width of widths) {
      if (!(await exists(path.join(publicDir, derivativeName(filename, width))))) {
        missing.push(width)
      }
    }
    const privateTarget = path.join(privateDir, filename)
    const clash = isPublic && (await exists(privateTarget))
    if (clash) {
      kindSummary.clashes.push(filename)
    }
    if (missing.length === 0 && (!isPublic || clash)) {
      kindSummary.alreadyComplete += 1
      return
    }
    kindSummary.derivativesToCreate += missing.length
    if (isPublic && !clash) {
      kindSummary.originalsToPrivatize += 1
    }
    if (!apply) {
      return
    }
    const created = []
    try {
      const metadata = await sharp(originalPath, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
      if (!metadata.width || !metadata.height) {
        throw new Error('unreadable image')
      }
      await fs.mkdir(publicDir, { recursive: true })
      for (const width of missing) {
        const target = path.join(publicDir, derivativeName(filename, width))
        const tmp = `${target}.tmp-${process.pid}-${width}`
        try {
          await sharp(originalPath, { limitInputPixels: MAX_INPUT_PIXELS })
            .rotate()
            .resize({ width, withoutEnlargement: true })
            .webp({ quality: QUALITY })
            .toFile(tmp)
          await fs.rename(tmp, target)
        } catch (err) {
          await fs.unlink(tmp).catch(() => undefined)
          throw err
        }
        created.push(target)
        kindSummary.derivativesCreated += 1
      }
      if (isPublic && !clash) {
        await fs.mkdir(privateDir, { recursive: true })
        await fs.rename(originalPath, privateTarget)
        kindSummary.originalsPrivatized += 1
      }
    } catch (err) {
      // A failed original keeps no half-set of derivatives.
      for (const file of created) {
        await fs.unlink(file).catch(() => undefined)
        kindSummary.derivativesCreated -= 1
      }
      kindSummary.failures.push({ filename, error: String(err && err.message ? err.message : err) })
    }
  }

  const publicOriginals = await listOriginals(publicDir, widths)
  const privateOriginals = await listOriginals(privateDir, widths)
  kindSummary.originalsPublic = publicOriginals.length
  kindSummary.originalsPrivate = privateOriginals.length
  for (const filename of publicOriginals) {
    await processOriginal(filename, publicDir, true)
  }
  for (const filename of privateOriginals) {
    await processOriginal(filename, privateDir, false)
  }
}

for (const job of jobs) {
  await processKind(job)
}
console.log(JSON.stringify(summary, null, 2))
