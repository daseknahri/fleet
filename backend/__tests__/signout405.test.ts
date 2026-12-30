import fs from 'fs'
import path from 'path'

const root = path.join(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('sign-out 405 regression (2026-12-23)', () => {
  it.each(['admin', 'frontend'])('%s resolves API host when build arg empty', (app) => {
    const env = read(`${app}/src/config/env.config.ts`)
    expect(env).toContain('resolveApiHost')
    expect(env).toContain('API_HOST: resolveApiHost()')
    expect(env).not.toContain('API_HOST: String(import.meta.env.VITE_BC_API_HOST)')
  })

  it.each(['admin', 'frontend'])('%s signout is best-effort, never uncaught', (app) => {
    const svc = read(`${app}/src/services/UserService.ts`)
    expect(svc).toContain("'/api/sign-out'")
    expect(svc).toContain('already signed out locally')
    expect(svc).toContain("document.cookie.split(';')")
  })

  it('backend sign-out route is POST', () => {
    expect(read('backend/src/routes/userRoutes.ts')).toContain('routes.route(routeNames.signout).post(signoutRateLimiter, userController.signout)')
    expect(read('backend/src/config/userRoutes.config.ts')).toContain("signout: '/api/sign-out'")
  })
})
