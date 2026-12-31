#!/usr/bin/env node
/**
 * R36 (gap-hunt #8) - support bundle generator.
 *
 * Produces a JSON bundle an agency/operator can send to support:
 * backend version, baked commit stamp (name only - the stamp
 * file content is a commit id, not a secret), config NAMES with
 * set/unset (values are NEVER read into the bundle), and a
 * redacted tail of a log file the operator names explicitly.
 *
 * Usage:
 *   node scripts/support-bundle.mjs [--log <path>] [--lines 200] [--out <path>]
 *
 * Without --out the bundle prints to stdout. Redaction rules
 * mirror backend/src/utils/fleetRegistry.ts redactLogLine -
 * keep them in sync.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SECRET_ASSIGNMENT = /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH)[A-Za-z0-9_]*)\s*[:=]\s*\S+/gi
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi
const GA_KEY = /\bga_live_[A-Za-z0-9_-]+\b/g
const WHSEC = /\bwhsec_[A-Za-z0-9_-]+\b/g

export const redactLogLine = (line) => line
  // Bearer first: 'Authorization: Bearer <token>' would otherwise
  // match the assignment rule on 'Authorization: Bearer' and
  // leave the token behind.
  .replace(BEARER, 'Bearer [redacted]')
  .replace(SECRET_ASSIGNMENT, '$1=[redacted]')
  .replace(URL_CREDENTIALS, '$1[redacted]@')
  .replace(GA_KEY, 'ga_live_[redacted]')
  .replace(WHSEC, 'whsec_[redacted]')

const argValue = (flag) => {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const backendVersion = () => {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'backend', 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Config names come from backend/.env.example (the canonical
 * name list) plus any BC_* name present in this process env.
 * Only presence is recorded - a set secret and a set public
 * value look identical in the bundle, on purpose.
 */
const configSection = () => {
  const names = new Set()
  const examplePath = join(repoRoot, 'backend', '.env.example')
  if (existsSync(examplePath)) {
    for (const line of readFileSync(examplePath, 'utf8').split(/\r?\n/)) {
      const match = /^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line)
      if (match) {
        names.add(match[1])
      }
    }
  }
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('BC_')) {
      names.add(name)
    }
  }
  return [...names].sort().map((name) => ({
    name,
    set: typeof process.env[name] === 'string' && process.env[name].trim() !== '',
  }))
}

const logTail = () => {
  const logPath = argValue('--log')
  if (!logPath) {
    return []
  }
  const linesRaw = Number.parseInt(argValue('--lines') || '200', 10)
  const count = Number.isFinite(linesRaw) ? Math.min(1000, Math.max(1, linesRaw)) : 200
  try {
    const lines = readFileSync(logPath, 'utf8').split(/\r?\n/)
    return lines.slice(-count).map((line) => redactLogLine(line))
  } catch {
    return [`[support-bundle] log file not readable: ${logPath}`]
  }
}

export const buildBundle = () => ({
  generatedAt: new Date().toISOString(),
  version: backendVersion(),
  // Presence of the fleet heartbeat opt-in is itself support
  // information; the URL/token values never enter the bundle.
  fleetRegistryEnabled: (process.env.BC_FLEET_REGISTRY_ENABLED || '').trim().toLowerCase() === 'true',
  config: configSection(),
  logTail: logTail(),
})

const isMain = process.argv[1]
  && fileURLToPath(import.meta.url) === process.argv[1]

if (isMain) {
  const bundle = JSON.stringify(buildBundle(), null, 2)
  const out = argValue('--out')
  if (out) {
    writeFileSync(out, `${bundle}\n`, 'utf8')
    console.log(`support bundle written to ${out}`)
  } else {
    console.log(bundle)
  }
}
