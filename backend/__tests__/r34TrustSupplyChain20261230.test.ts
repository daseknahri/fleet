import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * R34 lane 3 (gap-hunt #4) - supply-chain pins, read from source:
 * scheduled audit over EVERY lockfile, exact-tree installs only,
 * CI Node pinned to the Docker image pin, dependabot covering
 * every npm manifest + GitHub Actions. Pure suite (no DB): the
 * workflows themselves only run on GitHub, so the contract is
 * pinned here where a drift fails locally first.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// Normalize CRLF: a fresh Windows checkout (core.autocrlf) writes
// these files with \r\n, and the pins below match on \n.
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

// Every package-lock.json in the repo (root, apps, mobile, packages/*),
// discovered - not hardcoded - so a new lockfile without audit
// coverage fails this suite.
const discoverLockDirs = (): string[] => {
  const dirs: string[] = []
  const check = (rel: string) => {
    if (fs.existsSync(path.join(root, rel, 'package-lock.json'))) {
      dirs.push(rel === '' ? '.' : rel.split(path.sep).join('/'))
    }
  }
  check('')
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') {
      continue
    }
    check(entry.name)
    if (entry.name === 'packages') {
      for (const pkg of fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true })) {
        if (pkg.isDirectory()) {
          check(path.join('packages', pkg.name))
        }
      }
    }
  }
  return dirs.sort()
}

const workflowFiles = () => fs.readdirSync(path.join(root, '.github', 'workflows'))
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort()

describe('R34 supply chain (gap-hunt #4)', () => {
  const lockDirs = discoverLockDirs()

  it('discovers every lockfile (root, backend, frontend, admin, mobile, packages)', () => {
    expect(lockDirs).toContain('.')
    expect(lockDirs).toContain('backend')
    expect(lockDirs).toContain('frontend')
    expect(lockDirs).toContain('admin')
    expect(lockDirs).toContain('mobile')
    expect(lockDirs.filter((dir) => dir.startsWith('packages/')).length).toBeGreaterThanOrEqual(3)
  })

  it('scheduled audit workflow covers all lockfiles, ga-deploy, exact installs', () => {
    const audit = read('.github/workflows/dependency-audit.yml')
    expect(audit).toMatch(/schedule:/)
    expect(audit).toMatch(/cron:/)
    expect(audit).toContain('ga-deploy')
    expect(audit).toContain('workflow_dispatch')
    for (const dir of lockDirs) {
      expect(audit).toContain(`- ${dir}\n`)
    }
    expect(audit).toContain('npm ci')
    expect(audit).not.toContain('npm install')
    // Fail loud on prod high/critical; full tree report-only.
    expect(audit).toContain('npm audit --omit=dev --audit-level=high')
    expect(audit).toContain('continue-on-error: true')
    // Report, never auto-fix dependencies.
    expect(audit).not.toContain('audit fix')
    expect(audit).toContain('fail-fast: false')
  })

  it('CI Node is pinned to the Docker image pin everywhere', () => {
    const dockerPins = ['backend/Dockerfile', 'frontend/Dockerfile', 'admin/Dockerfile']
      .flatMap((rel) => [...read(rel).matchAll(/FROM node:([0-9]+\.[0-9]+\.[0-9]+)-alpine/g)]
        .map((match) => match[1]))
    expect(dockerPins.length).toBeGreaterThanOrEqual(3)
    const pin = dockerPins[0]
    expect(new Set(dockerPins).size).toBe(1)
    expect(read('.nvmrc').trim()).toBe(pin)

    for (const name of workflowFiles()) {
      const text = read(path.join('.github', 'workflows', name))
      expect(text).not.toContain('lts/*')
      expect(text).not.toContain('npm install')
      const versions = [...text.matchAll(/node-version:\s*\[?\s*'?([0-9]+\.[0-9]+\.[0-9]+)'?/g)]
        .map((match) => match[1])
      for (const version of versions) {
        expect(version).toBe(pin)
      }
      if (text.includes('actions/setup-node')) {
        // Every setup-node job resolves to the pin, directly or via matrix.
        expect(versions.length).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('dependabot covers every npm manifest plus GitHub Actions', () => {
    const dependabot = read('.github/dependabot.yml')
    expect(dependabot).toContain('version: 2')
    expect(dependabot).toContain('package-ecosystem: github-actions')
    for (const dir of lockDirs) {
      const directory = dir === '.' ? 'directory: /\n' : `directory: /${dir}\n`
      expect(dependabot).toContain(directory)
    }
    const npmEntries = dependabot.match(/package-ecosystem: npm/g) ?? []
    expect(npmEntries.length).toBe(lockDirs.length)
  })
})
