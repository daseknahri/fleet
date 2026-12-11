import path from 'node:path'
import asyncFs from 'node:fs/promises'

/**
 * R15 — containment for stored filenames. Several User fields hold a
 * bare filename inside a CDN directory (avatar, license,
 * contracts[].file, stampFile, clientDocuments[].file, car image).
 * Those values were historically caller-writable (mass assignment),
 * so a stored value like `../../something` must never be joined
 * onto a directory and unlinked. Every delete of a stored file goes
 * through here: the name must be exactly its own basename (no
 * separators, no NUL, no `.`/`..`, not absolute, not a URL) and the
 * resolved path must sit strictly inside the target directory.
 * Returns null for anything else — callers skip the unlink.
 */
export const resolveStoredFilePath = (dir: string, storedName: unknown): string | null => {
  if (typeof storedName !== 'string' || !storedName || storedName.includes('\0')) {
    return null
  }
  if (storedName.startsWith('http://') || storedName.startsWith('https://')) {
    return null
  }
  // Reject both separator flavours on every platform: a value stored
  // on Windows (`..\..\x`) must not traverse on POSIX or vice versa.
  if (storedName.includes('/') || storedName.includes('\\')) {
    return null
  }
  if (storedName !== path.basename(storedName) || storedName === '.' || storedName === '..') {
    return null
  }
  const baseDir = path.resolve(dir)
  const target = path.resolve(baseDir, storedName)
  if (!target.startsWith(baseDir + path.sep)) {
    return null
  }
  return target
}

/**
 * Best-effort unlink of a stored file. Returns true when a file was
 * removed, false when the name was rejected or the file was absent.
 * Never throws for a rejected/absent name; real IO errors propagate
 * so callers keep their existing best-effort logging.
 */
export const unlinkStoredFile = async (dir: string, storedName: unknown): Promise<boolean> => {
  const target = resolveStoredFilePath(dir, storedName)
  if (!target) {
    return false
  }
  try {
    await asyncFs.unlink(target)
    return true
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') {
      return false
    }
    throw err
  }
}
