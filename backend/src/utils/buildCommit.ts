import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/**
 * R29 (gap-hunt #2) - bake-only deploy commit stamp.
 *
 * The commit /health reports comes ONLY from the `.build-commit`
 * file the backend Dockerfile writes from the GIT_COMMIT build arg
 * while the image is built. Runtime environment is never consulted:
 * setting a commit env var in Coolify and restarting an old image
 * must not be able to make /health claim a head whose code is not
 * running (that was the pre-R29 behaviour, where the runtime value
 * won over the baked one). Restamping requires rebuilding the
 * image, which is exactly the event the stamp exists to prove.
 *
 * Anything that is not a plausible git SHA (empty, the provision
 * TODO placeholder, free text) normalizes to 'unknown' - the
 * endpoint never invents or echoes an operator-typed claim.
 */
export const normalizeBakedCommit = (raw: string | null | undefined): string => {
  const commit = (raw || '').trim().toLowerCase()
  return /^[0-9a-f]{7,64}$/.test(commit) ? commit : 'unknown'
}

/**
 * Read the baked stamp. With no argument the backend root is
 * resolved relative to this module and verified by package name
 * (same shape as the /health version reader), so it works from
 * src/utils (tests, dev: ../..) and from dist/src/utils (built
 * server: ../../..) - both land on backend/, where the Dockerfile
 * writes `.build-commit`. An explicit stamp-file path is accepted
 * for tests. A missing/unreadable stamp is 'unknown', never an
 * env fallback.
 */
export const readBakedCommit = async (stampFile?: string): Promise<string> => {
  if (stampFile) {
    try {
      return normalizeBakedCommit(await readFile(stampFile, 'utf8'))
    } catch {
      return 'unknown'
    }
  }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const roots = [
    path.resolve(here, '..', '..', '..'),
    path.resolve(here, '..', '..'),
  ]
  for (const root of roots) {
    try {
      const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { name?: unknown }
      if (pkg.name !== 'bookcars-backend') {
        continue
      }
    } catch {
      continue
    }
    try {
      return normalizeBakedCommit(await readFile(path.join(root, '.build-commit'), 'utf8'))
    } catch {
      return 'unknown'
    }
  }
  return 'unknown'
}
