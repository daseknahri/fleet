// Pure value-shape helpers for scripts/deploy-verify.mjs
// (R30 gap-hunt #6). No I/O, no secret values in any return:
// callers fail by env KEY NAME only, never echoing the value.
//
// R29 deploy-verify env assertions were presence-only, so the
// provision pack's own placeholders passed the preflight that was
// supposed to catch them (GIT_COMMIT=TODO-set-to-ga-deploy-head,
// VITE_BC_BRAND_*=TODO-agency-..., a placeholder backup path).
// The baked-stamp / frontend-build gates still caught them at the
// end - after a full three-image rebuild. These shapes fail them
// at env-preflight time instead.

/**
 * Provision placeholder shape: TODO, TODO-..., TODO_..., "TODO ...",
 * an angle-bracket placeholder (<this stack ...>), or the literal
 * strings brandCore.ts already treats as missing ('undefined',
 * 'null'). Same TODO regex as frontend/src/config/brandCore.ts.
 */
export const isPlaceholderValue = (value) => {
  const text = String(value ?? '').trim()
  if (!text) return false
  if (text === 'undefined' || text === 'null') return true
  if (/^TODO([-_ ].*)?$/i.test(text)) return true
  if (/^<[^>]+>$/.test(text)) return true
  return false
}

/** GIT_COMMIT build-arg shape: a 7-64 hex SHA (short or full). */
export const isHexCommit = (value) => /^[0-9a-f]{7,64}$/i.test(String(value ?? '').trim())

/**
 * Prefix match either direction (short head vs full SHA), the same
 * rule deploy-verify applies to the baked stamps. Both sides must
 * be hex commits first - a TODO placeholder never matches.
 */
export const commitShapeMatches = (value, expected) => {
  const got = String(value ?? '').trim().toLowerCase()
  const want = String(expected ?? '').trim().toLowerCase()
  if (!isHexCommit(got) || !isHexCommit(want)) return false
  return got.startsWith(want) || want.startsWith(got)
}

/**
 * Absolute path shape for backup dirs/files in an env file: POSIX
 * (/backups), Windows drive (D:\backups or D:/backups), or UNC
 * (\\host\share). Relative paths and placeholders fail - a backup
 * job with a relative dir writes wherever its cwd happens to be.
 */
export const isAbsolutePathValue = (value) => {
  const text = String(value ?? '').trim()
  if (!text || isPlaceholderValue(text)) return false
  if (text.startsWith('/')) return true
  if (/^[a-zA-Z]:[\\/]/.test(text)) return true
  if (text.startsWith('\\\\')) return true
  return false
}

/**
 * Brand value shape: present, non-empty, not a placeholder. (The
 * frontend build remains the loud backstop; this is the cheap
 * env-preflight that names the forgotten keys before building.)
 */
export const isUsableBrandValue = (value) => {
  const text = String(value ?? '').trim()
  return Boolean(text) && !isPlaceholderValue(text)
}
