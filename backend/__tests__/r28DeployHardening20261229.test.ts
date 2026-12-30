import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

/**
 * GA R28 deploy-bundle hardening (29 Dec 2026, base 58b30142) -
 * R27 gap-hunt #10 bundle + #9 customer-invoice consistency pins:
 *  - mailpit pinned to an exact version (was :latest)
 *  - Redis authenticated in prod compose (requirepass + backend
 *    BC_REDIS_URL + authenticated healthcheck), provision pack
 *    emits the per-client password, fail-loud interpolation
 *  - backend drops root: entrypoint chowns the cdn/backend_logs
 *    volumes as root, then su-exec node for setup + server
 *  - customer invoice summary is Issued-only and the customer PDF
 *    mirrors the trashed-booking wall (behaviour in r2a06 suite;
 *    source pins here so the shape cannot drift silently)
 *  - frontend compares the real lowercase enum values (the old
 *    'Issued'/'Draft' checks never matched, dead button)
 * Pure suite: no DB, no secret values asserted or printed.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const BASE_ARGS = {
  slug: 'agency2',
  brand: 'Agency Two',
  domain: 'agency.example.co.ma',
  'admin-email': 'owner@agency.example.co.ma',
  email: 'contact@agency.example.co.ma',
  phone: '+212 6 00 00 00 00',
  city: 'Tanger',
  address: '1 Rue Exemple, 90000 Tanger, Maroc',
  logo: '/agency2-logo.png',
  banner: '/agency2-banner.jpg',
}

describe('R28 mailpit pin (gap-hunt #10)', () => {
  test('prod compose pins mailpit to an exact version, never latest', () => {
    const compose = read('docker-compose.prod.yml')
    expect(compose).toContain('image: axllent/mailpit:v1.29.7')
    expect(compose).not.toContain('axllent/mailpit:latest')
    // Neighbours stay pinned too (the bundle must not unpin them).
    expect(compose).toContain('image: mongo:7.0.12')
    expect(compose).toContain('image: redis:7.4.12-alpine')
    // Catcher stays internal-only: no ports, no FQDN on mailpit.
    const mailpit = compose.split('\n  mailpit:\n')[1].split('\n  bc-admin:')[0]
    expect(mailpit).not.toContain('ports:')
    expect(mailpit).not.toContain('SERVICE_FQDN')
  })
})

describe('R28 Redis auth compose + provision parity (gap-hunt #10)', () => {
  test('redis requires pass, backend URL carries it, healthcheck authenticates', () => {
    const compose = read('docker-compose.prod.yml')
    // Server side: requirepass with fail-loud interpolation (an
    // unset var breaks compose, never boots unauthenticated).
    expect(compose).toContain('"--requirepass", "${SERVICE_PASSWORD_REDIS:?')
    // Client side: BC_REDIS_URL forwarded with the same value
    // (previously unforwarded, baked unauthenticated URL won).
    expect(compose).toContain(
      'BC_REDIS_URL: redis://:${SERVICE_PASSWORD_REDIS:?',
    )
    expect(compose).toContain('@redis:6379')
    // Healthcheck authenticates; bare ping would NOAUTH forever and
    // hold frontend start via depends_on service_healthy.
    expect(compose).toContain('redis-cli -a ${SERVICE_PASSWORD_REDIS} --no-auth-warning ping')
    expect(compose).not.toContain('test: ["CMD", "redis-cli", "ping"]')
    // Still internal-only: redis publishes no host port.
    const redis = compose.split('\n  redis:\n')[1].split('\n  bc-backend:')[0]
    expect(redis).not.toContain('ports:')
  })

  test('provision pack emits SERVICE_PASSWORD_REDIS and checklist verifies it', async () => {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles(BASE_ARGS, {
      mongoPassword: 'fixture-mongo',
      redisPassword: 'fixture-redis',
    })
    expect(env).toContain('SERVICE_PASSWORD_REDIS=fixture-redis')
    expect(env).toContain('SERVICE_PASSWORD_MONGO=fixture-mongo')
    expect(checklist).toContain('SERVICE_PASSWORD_REDIS')
    // Generated default is hex (URL-safe in BC_REDIS_URL) and unique
    // per call, never the mongo value reused.
    const generated = prov.buildProvisionFiles(BASE_ARGS, {})
    const line = generated.env.split('\n')
      .find((l: string) => l.startsWith('SERVICE_PASSWORD_REDIS='))
    expect(line).toMatch(/^SERVICE_PASSWORD_REDIS=[0-9a-f]{64}$/)
    expect(generated.env).not.toContain('SERVICE_PASSWORD_MONGO=' + line.split('=')[1])
  })
})

describe('R28 backend non-root (gap-hunt #10)', () => {
  test('entrypoint chowns volumes as root then drops to node', () => {
    const entrypoint = read('backend/docker-entrypoint.sh')
    expect(entrypoint).toContain('if [ "$(id -u)" = "0" ]; then')
    expect(entrypoint).toContain(
      'find /var/www/cdn/bookcars /bookcars/backend/logs ! -user node -exec chown node:node {} +',
    )
    expect(entrypoint).toContain('exec su-exec node "$0" "$@"')
    // Setup + server run after the drop, exec-form PID 1 preserved.
    expect(entrypoint.indexOf('su-exec node')).toBeLessThan(
      entrypoint.indexOf('node dist/src/setup/setup.js'),
    )
    expect(entrypoint).toContain(
      'exec node --import ./dist/src/monitoring/instrument.js dist/src',
    )
    const dockerfile = read('backend/Dockerfile')
    expect(dockerfile).toContain('RUN apk add --no-cache su-exec')
    // No plain USER node: it would break existing root-owned volumes
    // before the entrypoint could migrate them.
    expect(dockerfile).not.toMatch(/^USER /m)
    expect(dockerfile).toContain('ENTRYPOINT ["./docker-entrypoint.sh"]')
  })
})

describe('R28 customer invoice consistency (gap-hunt #9)', () => {
  test('summary is Issued-only, PDF mirrors the trashed wall', () => {
    const controller = read('backend/src/controllers/invoiceController.ts')
    const byBooking = controller.split('export const getCustomerInvoiceByBooking')[1]
      .split('export const getCustomerInvoicePdf')[0]
    expect(byBooking).toContain('status: bookcarsTypes.InvoiceStatus.Issued')
    expect(byBooking).not.toContain('InvoiceStatus.Voided')
    expect(byBooking).toContain('booking.deletedAt')
    const pdf = controller.split('export const getCustomerInvoicePdf')[1]
    expect(pdf).toContain("select('driver deletedAt')")
    expect(pdf).toContain('if (booking.deletedAt) {')
  })

  test('frontend compares lowercase enum values, no dead Draft branch', () => {
    for (const rel of [
      'frontend/src/pages/Booking.tsx',
      'frontend/src/components/CheckoutStatus.tsx',
    ]) {
      const src = read(rel)
      expect(src).toContain("invoice.status === 'issued'")
      expect(src).not.toContain("invoice.status === 'Issued'")
      expect(src).not.toContain("invoice.status === 'Draft'")
    }
  })
})
