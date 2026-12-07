/**
 * Playwright global setup — runs once before the tests.
 *
 * 1. Starts a single-node in-memory MongoDB replica set (`testset`) via
 *    mongodb-memory-server (same pattern as the Jest launcher).
 * 2. Writes the connection URI + server PIDs to e2e/.test-env.json
 *    (gitignored) for global-teardown and the specs to use.
 * 3. Creates the local CDN dirs (e2e/.cdn/*) the backend requires.
 * 4. Writes frontend/.env.local + admin/.env.local so the dev servers
 *    point at the E2E backend (4102) instead of the Docker container
 *    backend (4002). Removed again by global-teardown.
 * 5. Rebuilds the backend if its dist is older than the sources.
 * 6. Seeds the dev dataset (seed-dev: supplier, locations, cars, customer,
 *    admin) against the in-memory DB.
 * 7. Runs the repo's own setup script (dist/src/setup/setup.js), which
 *    creates the admin user (admin@bookcars.ma) if missing — seed-dev
 *    does NOT create it, and the backend does not create it at boot.
 * 8. Seeds the late-return fixture (e2e/setup/seed-late-return.mjs): an
 *    Active booking past `to` on the Toyota Camry, for spec (d). It is
 *    seeded directly because validateBookingWindow refuses past pickups
 *    through the API/UI — see the seeder's header comment. The Camry is
 *    used so no other spec is affected.
 * 9. Starts the three servers (backend :4102, frontend :3102, admin :3101)
 *    and waits until each answers. Server logs go to e2e/logs/.
 *
 * Global setup OWNS the servers on purpose: Playwright starts its
 * `webServer` entries BEFORE globalSetup runs, so a webServer that needs
 * globalSetup's output (the in-memory DB URI, the .env.local overrides)
 * deadlocks — the server waits for a file globalSetup has not written
 * yet. Starting them here, after the DB + seed, avoids that entirely.
 *
 * NOTHING here touches production. The DB + servers live only for this run.
 */
import { spawn, spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { testEnv, cdnRoot, CDN_DIRS, viteEnvLocal } from './helpers/test-env.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const backendDir = path.join(repoRoot, 'backend')
const envFile = path.join(__dirname, '.test-env.json')
const logsDir = path.join(__dirname, 'logs')

const BACKEND_URL = 'http://localhost:4102'
const FRONTEND_URL = 'http://localhost:3102'
const ADMIN_URL = 'http://localhost:3101'

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    // .cmd files need a shell on Windows (CreateProcess cannot run them
    // directly); a bare spawn fails silently with a non-zero exit.
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', shell: command.endsWith('.cmd') })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`))
      }
    })
  })
}

function newestMtime(dir: string, ext: string): number {
  let newest = 0
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') {
        continue
      }
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && full.endsWith(ext)) {
        newest = Math.max(newest, fs.statSync(full).mtimeMs)
      }
    }
  }
  walk(dir)
  return newest
}

/** Kill any process listening on `port` (leftover from a crashed run). */
function killPort(port: number): void {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess"`,
      { encoding: 'utf8' },
    ).trim()
    for (const pid of [...new Set(out.split(/\s+/).filter(Boolean))]) {
      try {
        execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' })
        console.log(`[e2e setup] killed leftover listener pid ${pid} on port ${port}`)
      } catch {
        // Already gone — fine.
      }
    }
  } catch {
    // Nothing listening — fine.
  }
}

async function waitForUrl(url: string, label: string, timeoutMs = 180_000): Promise<void> {
  const started = Date.now()
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) })
      if (res.ok) {
        console.log(`[e2e setup] ${label} ready (${url})`)
        return
      }
    } catch {
      // Not up yet.
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`[e2e setup] ${label} did not answer ${url} within ${timeoutMs}ms`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(logsDir, { recursive: true })

  // 1. In-memory replica set (single node is enough for transactions).
  console.log('[e2e setup] starting in-memory MongoDB replica set (testset)...')
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: 'testset', storageEngine: 'wiredTiger' },
  })
  let mongoUri = replSet.getUri()
  if (!mongoUri.includes('replicaSet=')) {
    mongoUri += (mongoUri.includes('?') ? '&' : '?') + 'replicaSet=testset&directConnection=true'
  }
  const mongoPort = Number(new URL(mongoUri).port)
  const serverPids: Record<string, number> = {}
  // Merges into the existing file (read + spread) instead of overwriting:
  // the late-return seeder writes its fixture into this file between
  // setup steps, and a later write must not clobber it.
  const writeEnvFile = (): void => {
    let previous: Record<string, unknown> = {}
    try {
      previous = JSON.parse(fs.readFileSync(envFile, 'utf8')) as Record<string, unknown>
    } catch {
      // First write — no previous file.
    }
    fs.writeFileSync(envFile, JSON.stringify({ ...previous, mongoUri, mongoPort, serverPids }, null, 2))
  }
  writeEnvFile()
  console.log(`[e2e setup] mongo at ${mongoUri.replace(/\/\/.*@/, '//')}`)

  const env: NodeJS.ProcessEnv = { ...process.env, ...testEnv(mongoUri) }

  // 2. Local CDN dirs the backend requires at boot.
  for (const dir of CDN_DIRS) {
    fs.mkdirSync(path.join(cdnRoot, dir), { recursive: true })
  }

  // 3. Point the dev servers at the E2E backend (4102). Their .env pins
  // VITE_BC_API_HOST to localhost:4002 (held by the Docker dev stack), so
  // a .env.local override is written here and removed by global-teardown.
  // Overwriting (not just creating) so a stale file from a crashed run
  // can never point at a dead port.
  fs.writeFileSync(path.join(repoRoot, 'frontend', '.env.local'), viteEnvLocal(false))
  fs.writeFileSync(path.join(repoRoot, 'admin', '.env.local'), viteEnvLocal(true))
  console.log('[e2e setup] wrote frontend/.env.local + admin/.env.local (API host 4102)')

  // 4. Rebuild the backend if dist is stale (W5/W6 land as source changes).
  // `npm run build` starts with `rimraf dist`, so a failed build would
  // DELETE the last good dist — back it up first and restore it on
  // failure (this already happened once: a mid-edit tree with type
  // errors wiped dist and the suite could not run at all).
  const distDir = path.join(backendDir, 'dist')
  const distIndex = path.join(distDir, 'src', 'index.js')
  const distBak = path.join(backendDir, 'dist.e2e-bak')
  const srcNewest = Math.max(newestMtime(path.join(backendDir, 'src'), '.ts'), newestMtime(path.join(repoRoot, 'packages'), '.ts'))
  const distNewest = fs.existsSync(distIndex) ? newestMtime(distDir, '.js') : 0
  if (!fs.existsSync(distIndex) || srcNewest > distNewest) {
    console.log('[e2e setup] backend dist is stale — rebuilding (npm run build)...')
    if (fs.existsSync(distDir)) {
      fs.rmSync(distBak, { recursive: true, force: true })
      fs.cpSync(distDir, distBak, { recursive: true })
    }
    try {
      await run('npm.cmd', ['run', 'build'], backendDir, env)
      fs.rmSync(distBak, { recursive: true, force: true })
    } catch (err) {
      // The tree may be mid-edit by another worker and not compile (type
      // errors in uncommitted sources). Restore the last good dist and
      // test that instead of blocking: warn loudly and continue. Only
      // fail hard when there is no dist at all to run.
      if (fs.existsSync(distBak)) {
        fs.rmSync(distDir, { recursive: true, force: true })
        fs.cpSync(distBak, distDir, { recursive: true })
        fs.rmSync(distBak, { recursive: true, force: true })
        console.log(
          `[e2e setup] WARNING: backend build failed (${err instanceof Error ? err.message : err}) — restored the previous dist (last good build). The tree needs a fix before the suite can test the newest sources.`,
        )
      } else {
        throw err
      }
    }
  } else {
    console.log('[e2e setup] backend dist is fresh — skipping build')
  }

  // 5. Seed the dev dataset (idempotent, manifest-tracked).
  console.log('[e2e setup] seeding dev data (seed-dev)...')
  await run('node', [path.join('dist', 'scripts', 'seed-dev.js')], backendDir, env)

  // 6. Create the admin user (admin@bookcars.ma). seed-dev does NOT create
  // it and the backend does not create it at boot — the repo's own setup
  // script does (idempotent: skips if the user already exists). It also
  // installs the default user avatars into the local CDN dir.
  console.log('[e2e setup] creating admin user (setup script)...')
  await run('node', [path.join('dist', 'src', 'setup', 'setup.js')], backendDir, env)

  // 6b. R13-INF-02 — setup.js now seeds a missing admin with a RANDOM
  // one-time password + mustChangePassword, so the E2E suite (which signs
  // in as admin with the documented dev-seed password B00kC4r5) could not
  // log in at all ("Incorrect email or password", setup step failed, 13
  // specs never ran). Reset the E2E admin to the known test credentials
  // (test database only — no production behavior changes).
  console.log('[e2e setup] resetting E2E admin to dev-seed credentials...')
  await run('node', [path.join('e2e', 'setup', 'reset-e2e-admin.mjs')], repoRoot, env)

  // 7. Late-return fixture for spec (d) — an Active booking past `to` on
  // the Camry (see e2e/setup/seed-late-return.mjs for why it is seeded
  // directly instead of through the API).
  console.log('[e2e setup] seeding late-return fixture (Camry)...')
  await run('node', [path.join('e2e', 'setup', 'seed-late-return.mjs')], repoRoot, env)

  // 6. Start the servers (globalSetup owns them — see the header comment).
  // Clear any leftovers on the E2E-only ports first.
  for (const port of [4102, 3102, 3101]) {
    killPort(port)
  }

  const backendLogFd = fs.openSync(path.join(logsDir, 'backend.log'), 'a')
  const backend = spawn('node', [path.join('dist', 'src', 'index.js')], {
    cwd: backendDir,
    stdio: ['ignore', backendLogFd, backendLogFd],
    shell: false,
    env,
  })
  if (!backend.pid) {
    throw new Error('[e2e setup] backend failed to spawn')
  }
  serverPids.backend = backend.pid
  // The backend is up before vite builds finish; record its PID now so a
  // later failure still lets teardown kill it (do not wait for vite).
  writeEnvFile()

  const startVite = (appDir: string, port: string, label: string): number => {
    const dir = path.join(repoRoot, appDir)
    const viteEnv: NodeJS.ProcessEnv = {
      ...process.env,
      VITE_PORT: port,
      VITE_HMR_PORT: port,
      VITE_HMR_CLIENT_PORT: port,
    }
    const build = spawnSync('npm.cmd', ['run', 'ts:build'], { cwd: dir, stdio: 'inherit', shell: true, env: viteEnv })
    if (build.status !== 0) {
      throw new Error(`[e2e setup] ${label} ts:build failed — not starting vite`)
    }
    const logFd = fs.openSync(path.join(logsDir, `${label}.log`), 'a')
    const child = spawn(
      'node',
      [path.join('node_modules', 'vite', 'bin', 'vite.js'), '--port', port, '--strictPort', '--host', '127.0.0.1'],
      { cwd: dir, stdio: ['ignore', logFd, logFd], shell: false, env: viteEnv },
    )
    if (!child.pid) {
      throw new Error(`[e2e setup] ${label} vite failed to spawn`)
    }
    serverPids[label] = child.pid
    writeEnvFile()
    return child.pid
  }
  serverPids.frontend = startVite('frontend', '3102', 'frontend')
  serverPids.admin = startVite('admin', '3101', 'admin')
  writeEnvFile()

  await waitForUrl(`${BACKEND_URL}/health`, 'backend')
  await waitForUrl(FRONTEND_URL, 'frontend')
  await waitForUrl(ADMIN_URL, 'admin')
  console.log('[e2e setup] done.')
}

export default main
