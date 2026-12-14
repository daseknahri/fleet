/**
 * Playwright global teardown — runs once after the tests.
 *
 * - Stops the three servers global-setup started (PIDs recorded in
 *   e2e/.test-env.json).
 * - Stops the in-memory mongod started by global-setup (found by its
 *   listening port, also recorded in e2e/.test-env.json).
 * - Deletes the .env.local overrides global-setup wrote into frontend/
 *   and admin/ (so a run never leaves the dev servers pointed at the
 *   E2E backend) and removes the env file.
 * Never fails the run: any error here is logged and swallowed.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envFile = path.join(__dirname, '.test-env.json')

function killPid(pid: number, label: string): void {
  try {
    // R13 visual gate: /T kills the whole tree. Without it only the npm/cmd
    // parent dies and the vite/backend node child survives holding its
    // port, so the NEXT run's setup gets EADDRINUSE and its tests run
    // against the stale servers (and the stale in-memory DB).
    execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' })
    console.log(`[e2e teardown] stopped ${label} pid ${pid}`)
  } catch {
    // Already gone — fine.
  }
}

async function main(): Promise<void> {
  try {
    if (!fs.existsSync(envFile)) {
      return
    }
    const { mongoPort, serverPids } = JSON.parse(fs.readFileSync(envFile, 'utf8')) as {
      mongoPort: number
      serverPids?: Record<string, number>
    }
    if (serverPids) {
      for (const [label, pid] of Object.entries(serverPids)) {
        killPid(pid, label)
      }
    }
    if (mongoPort) {
      try {
        const out = execSync(
          `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${mongoPort} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess"`,
          { encoding: 'utf8' },
        ).trim()
        const pids = [...new Set(out.split(/\s+/).filter(Boolean))]
        for (const pid of pids) {
          killPid(Number(pid), 'mongod')
        }
      } catch {
        console.log('[e2e teardown] no mongod listener found — nothing to stop')
      }
    }
    fs.unlinkSync(envFile)
    // Remove the .env.local overrides (safe if already gone).
    for (const appDir of ['frontend', 'admin']) {
      const envLocal = path.resolve(__dirname, '..', appDir, '.env.local')
      try {
        fs.unlinkSync(envLocal)
        console.log(`[e2e teardown] removed ${appDir}/.env.local`)
      } catch {
        // Already gone — fine.
      }
    }
  } catch (err) {
    console.log('[e2e teardown] warning (ignored):', err instanceof Error ? err.message : err)
  }
}

export default main
