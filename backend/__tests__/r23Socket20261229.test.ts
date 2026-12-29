import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import request from 'supertest'
import { appRequest, closeAppRequests } from './appRequest'

/**
 * R23 socket pins (2026-12-29).
 *
 * R22 shard 3 lost one financeF7 test to `connect ENOBUFS` - the
 * Windows ephemeral budget drained by per-request supertest servers
 * plus superagent `agent: false` client sockets (2,130 call sites).
 * The fix is the shared keep-alive helper in appRequest.ts: one
 * listening server per app identity, one pooled http.Agent, no
 * cookie jar (parity with the old plain call), teardown from
 * setupTests via the globalThis closer. These pins prove socket
 * reuse against a bare handler (no DB, no express app), prove the
 * old shape really did churn, and pin the migration so new suites
 * cannot quietly reintroduce the per-request shape. The runner's
 * adaptive TimeWait cooldown is pinned by source.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

// Bare handler recording the client ephemeral port per request:
// distinct ports == distinct client sockets the OS had to allocate.
const seenPorts: number[] = []
const handler = (req: any, res: any) => {
  seenPorts.push(req.socket.remotePort)
  res.setHeader('set-cookie', 'r23-pin=1; Path=/')
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({
    cookie: req.headers.cookie || null,
    connection: req.headers.connection || null,
  }))
}

describe('R23 shared keep-alive app request helper', () => {
  it('reuses one socket for 50 sequential requests', async () => {
    seenPorts.length = 0
    for (let i = 0; i < 50; i++) {
      const res = await appRequest(handler).get('/ping')
      expect(res.status).toBe(200)
      expect(res.body.connection).toBe('keep-alive')
    }
    expect(seenPorts).toHaveLength(50)
    expect(new Set(seenPorts).size).toBe(1)
  })

  it('does not persist cookies between requests (plain-call parity)', async () => {
    const first = await appRequest(handler).get('/ping')
    expect(first.headers['set-cookie']).toBeTruthy()
    const second = await appRequest(handler).get('/ping')
    expect(second.body.cookie).toBeNull()
  })

  it('pools concurrent requests and reuses the pool afterwards', async () => {
    seenPorts.length = 0
    const results = await Promise.all(
      Array.from({ length: 12 }, () => appRequest(handler).get('/ping')),
    )
    for (const res of results) {
      expect(res.status).toBe(200)
    }
    const pooled = new Set(seenPorts)
    expect(pooled.size).toBeGreaterThanOrEqual(1)
    expect(pooled.size).toBeLessThanOrEqual(12)
    const after = await appRequest(handler).get('/ping')
    expect(after.status).toBe(200)
    // The sequential request after the burst reuses a pooled socket
    // instead of allocating a new ephemeral port.
    expect(pooled.has(seenPorts[seenPorts.length - 1])).toBe(true)
  })

  it('close then recreate works (teardown does not poison the app)', async () => {
    await closeAppRequests()
    const res = await appRequest(handler).get('/ping')
    expect(res.status).toBe(200)
    const again = await appRequest(handler).post('/ping').send({ ok: true })
    expect(again.status).toBe(200)
  })

  it('old plain supertest shape churns ephemeral ports (contrast)', async () => {
    seenPorts.length = 0
    for (let i = 0; i < 20; i++) {
      const res = await request(handler).get('/ping')
      expect(res.status).toBe(200)
    }
    expect(seenPorts).toHaveLength(20)
    expect(new Set(seenPorts).size).toBeGreaterThanOrEqual(5)
  })

  it('helper, teardown, runner cooldown and migration are pinned', () => {
    const helper = read('backend/__tests__/appRequest.ts')
    expect(helper).toContain('keepAlive: true')
    expect(helper).toContain('maxSockets: 64')
    expect(helper).toContain('maxFreeSockets: 16')
    expect(helper).toContain('server.listen(0)')
    expect(helper).toContain('__gaCloseAppRequests')
    // No cookie jar: the supertest agent must stay unused.
    expect(helper).not.toContain('request.agent')

    const setup = read('backend/__tests__/setupTests.ts')
    expect(setup).toContain('__gaCloseAppRequests')

    const runner = read('scripts/run-jest-local.ps1')
    expect(runner).toContain('MaxCooldownSeconds')
    expect(runner).toContain('TimeWaitThreshold')
    expect(runner).toContain('cooldown extended')
    // Port-scoped throwaway containers: parallel lanes on distinct
    // ports must not remove each other's Mongo/Redis mid-suite.
    expect(runner).toContain('ga-jest-mongo-$MongoPort')
    expect(runner).toContain('ga-jest-redis-$RedisPort')

    const setupDoc = read('SETUP.md')
    expect(setupDoc).toContain('appRequest')

    // Migration pin: no suite may go back to the per-request shape.
    // The needles are built by concatenation so this file itself
    // does not contain them.
    const needles = ['request(' + 'app)', 'request(' + 'newApp)']
    const offenders: string[] = []
    for (const name of fs.readdirSync(here)) {
      if (!name.endsWith('.ts')) {
        continue
      }
      const text = fs.readFileSync(path.join(here, name), 'utf8')
      for (const needle of needles) {
        if (text.includes(needle)) {
          offenders.push(`${name}: ${needle}`)
        }
      }
    }
    expect(offenders).toEqual([])

    const finance = read('backend/__tests__/financeF7.integration.test.ts')
    expect(finance).toContain("from './appRequest'")
    expect(finance).toContain('appRequest(app)')
  })
})
