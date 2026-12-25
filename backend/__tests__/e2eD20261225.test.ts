import fs from 'fs'
import path from 'path'

const root = path.join(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

// E2E lane D static audit (2026-12-25): client/backend contract drift
// found by inventorying every service call against backend routes.
describe('e2e-d audit regressions (2026-12-25)', () => {
  it.each(['admin', 'frontend'])('%s service URLs have no trailing space or slash-space', (app) => {
    const dir = path.join(root, app, 'src', 'services')
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8')
      const bad = src.match(/'\/api\/[^']*\s'/g) || []
      expect({ file, bad }).toEqual({ file, bad: [] })
    }
  })

  it.each(['admin', 'frontend'])('%s confirmEmail uses GET, matching the backend route', (app) => {
    const svc = read(`${app}/src/services/UserService.ts`)
    const block = svc.slice(svc.indexOf('export const confirmEmail'), svc.indexOf('export const confirmEmail') + 320)
    expect(block).toContain('.get(')
    expect(block).not.toContain('.post(')
    expect(read('backend/src/routes/userRoutes.ts')).toContain('routes.route(routeNames.confirmEmail).get(')
  })

  it('frontend notification URLs are lowercase, matching backend + admin', () => {
    const svc = read('frontend/src/services/NotificationService.ts')
    expect(svc).not.toContain('/api/Notifications')
    expect(svc).not.toContain('mark-Notifications')
    expect(svc).not.toContain('delete-Notifications')
    expect(svc).toContain('/api/notifications/')
  })

  it('stripe create-session/intent 410 stubs are registered routes', () => {
    const routes = read('backend/src/routes/stripeRoutes.ts')
    expect(routes).toContain('routeNames.createCheckoutSession')
    expect(routes).toContain('stripeController.createCheckoutSession')
    expect(routes).toContain('routeNames.createPaymentIntent')
    expect(routes).toContain('stripeController.createPaymentIntent')
  })

  it.each(['admin', 'frontend'])('%s helper.error does not console.log every error', (app) => {
    expect(read(`${app}/src/utils/helper.ts`)).not.toContain('console.log(err)')
  })

  it('frontend geolocation helper is silent on failure (returns null)', () => {
    const helper = read('frontend/src/utils/helper.ts')
    const block = helper.slice(helper.indexOf('export const getLocation'), helper.indexOf('export const downloadURI'))
    expect(block).not.toContain('console.log')
  })
})
