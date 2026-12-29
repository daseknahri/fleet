import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * R21 reproducibility pins (2026-12-29).
 *
 * 1. node_modules junction chain: scripts/bootstrap-worktree.ps1 must
 *    resolve the full chain to the final real target and refuse an
 *    empty one - the r15 -> r13 -> r12 -> count-0 chain and the
 *    doors-v2 donor being a chain itself are the recorded failures.
 * 2. Jest harness ENOBUFS/mailer flake: scripts/run-jest-local.ps1 is
 *    the one-lane sequential shape with a local Mailpit fail-fast;
 *    mailHelper's loopback-wins-over-CI behaviour is unit-tested in
 *    mail.test.ts, the teardown close is pinned here by source.
 * 3. bookingController eslint: the 93 brace-style/curly errors were
 *    autofixed and the unused nodemailer import removed; pin the
 *    import stays gone (the lint count itself is a check, not a test).
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('R21 reproducibility', () => {
  it('bootstrap script resolves junction chains and refuses empty targets', () => {
    const script = read('scripts/bootstrap-worktree.ps1')
    expect(script).toContain('Resolve-FinalTarget')
    expect(script).toContain('CYCLE detected')
    expect(script).toContain('EMPTY (count 0)')
    expect(script).toContain('ga-doors-v2-20261229')
    expect(script).toContain('reactjs-social-login')
    expect(script).toContain('jest.cmd')
    expect(script).toContain('BOOTSTRAP-OK')
    // Repair must delete the junction link only, never recurse.
    expect(script).toContain('[System.IO.Directory]::Delete($dest, $false)')
    expect(script).not.toContain('Remove-Item -Recurse')
  })

  it('jest runner is one sequential lane with a Mailpit fail-fast', () => {
    const script = read('scripts/run-jest-local.ps1')
    expect(script).toContain('ONE lane, sequential')
    expect(script).toContain('no mail catcher listening')
    expect(script).toContain("BC_SMTP_HOST = '127.0.0.1'")
    expect(script).toContain('CooldownSeconds')
    expect(script).toContain('bookcars-jest-test-shard')
    expect(script).toContain('globalSetup.js')
  })

  it('test teardown closes the mail pool, mailHelper prefers loopback under CI', () => {
    const setup = read('backend/__tests__/setupTests.ts')
    expect(setup).toContain('closeMailTransporter')
    // R22: teardown must never import mailHelper (nodemailer ESM
    // module-cache crash after resetModules suites, sentry.test);
    // it calls the closer mailHelper registers on globalThis.
    expect(setup).not.toContain("import('../src/utils/mailHelper.js')")
    expect(setup).toContain('__gaCloseMailTransporter')
    const mail = read('backend/src/utils/mailHelper.ts')
    expect(mail).toContain('shouldUseEthereal(env.CI, env.SMTP_HOST)')
    expect(mail).toContain('export const closeMailTransporter')
    expect(mail).toContain('__gaCloseMailTransporter = closeMailTransporter')
    expect(mail).toContain('maxConnections: env.CI ? 2 : 5')
  })

  it('bookingController has no unused nodemailer value import', () => {
    const controller = read('backend/src/controllers/bookingController.ts')
    expect(controller).not.toContain("import * as nodemailer from 'nodemailer'")
    expect(controller).toContain("import type { SendMailOptions } from 'nodemailer'")
  })

  it('SETUP.md documents the bootstrap and jest harness shape', () => {
    const setup = read('SETUP.md')
    expect(setup).toContain('bootstrap-worktree.ps1')
    expect(setup).toContain('run-jest-local.ps1')
    expect(setup).toContain('Ethereal')
  })
})
