import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// Heavy 26 Dec 2026 (round b) - residuals after prod a5e97d8d:
// 1. Controller catch-alls answered a blind 500 for client faults
//    (Mongoose ValidationError/CastError, duplicate-key race) even
//    though classifyHttpError exists for the app handler. The
//    operator saw "server error" for a bad field, and frontend
//    400/409 branches never fired.
// 2. CDN env String(undefined) baked the literal "undefined" into
//    every image URL when a build arg was missing (same class as
//    the sign-out 405 API-host bug, fixed for API_HOST only).
// 3. getCurrentUser/getStayConnected JSON.parse unguarded: one
//    corrupted storage value crashed every page instead of
//    signing out cleanly.
describe('heavy 26 Dec b (red-first)', () => {
  it('sendCaughtError classifies client faults, keeps true 500s, never leaks', async () => {
    const { sendCaughtError } = await import('../src/utils/httpError')
    const run = (err: unknown) => {
      const out: { status?: number, body?: unknown } = {}
      const res = {
        status: (s: number) => { out.status = s; return res },
        send: (b: unknown) => { out.body = b; return res },
      }
      sendCaughtError(res as never, err, 'ERROR')
      return out
    }
    expect(run(Object.assign(new Error('bad enum'), { name: 'ValidationError' })).status).toBe(400)
    expect(run(Object.assign(new Error('bad id'), { name: 'CastError' })).status).toBe(400)
    expect(run(Object.assign(new Error('dup'), { code: 11000 })).status).toBe(409)
    expect(run(new Error('boom secret internals')).status).toBe(500)
    expect(String(run(new Error('boom secret internals')).body)).not.toContain('secret')
  })

  it('no controller catch-all still sends a blind 500 ERROR', () => {
    const dir = path.join(process.cwd(), 'src/controllers')
    const offenders: string[] = []
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      if (src.includes("res.status(500).send(i18n.t('ERROR'))")) offenders.push(f)
    }
    expect(offenders).toEqual([])
  })

  it('CDN and reCAPTCHA env never bake the literal undefined', () => {
    for (const f of ['../admin/src/config/env.config.ts', '../frontend/src/config/env.config.ts']) {
      const src = read(f)
      expect(src).not.toMatch(/CDN_\w+: String\(import\.meta\.env/)
      expect(src).toContain("RECAPTCHA_SITE_KEY: String(import.meta.env.VITE_BC_RECAPTCHA_SITE_KEY || '')")
      expect(src).toContain('/cdn/bookcars/')
    }
  })

  it('stored-user reads never throw on corrupted storage', () => {
    for (const f of ['../admin/src/services/UserService.ts', '../frontend/src/services/UserService.ts']) {
      const src = read(f)
      expect(src).not.toMatch(/const user = JSON\.parse\(localStorage\.getItem\('bc-(be|fe)-user'\)/)
      expect(src).toContain('parseStoredUser')
    }
    const fe = read('../frontend/src/services/UserService.ts')
    expect(fe).toMatch(/getStayConnected[\s\S]{0,200}try \{/)
  })
})
