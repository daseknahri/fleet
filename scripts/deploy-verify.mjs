#!/usr/bin/env node
// GA deploy-verify — Round 24 lane 2 (gap-hunt R23 #5), committed
// into scripts/ in Round 28 (gap-hunt R28 #3: the provision
// checklist ordered this gate but a fresh checkout did not carry
// it). R28 also asserts /health disk state (gap-hunt #5) and the
// backup-job env incl. BC_BACKUP_CDN_DIR (R27 fail-loud), and
// accepts the real Coolify SMTP names BC_SMTP_* (provision/compose)
// alongside the legacy SMTP_* set. R29 (gap-hunt #2): the commit
// stamp is bake-only (backend .build-commit, admin/frontend
// /version.json, all from the GIT_COMMIT build arg; runtime env
// cannot restamp an old image) and --deploy asserts all three
// images, so a partial build (backend rebuilt, admin/frontend
// stale or skipped) fails instead of passing on the API alone.
// R32 (gap-hunt #3): the storefront shell must carry the
// AutoRental JSON-LD built from the brand env (name/url match the
// env brand, no invented geo/hours/rating; omitted entirely when
// indexing is held back) - a pre-R32 frontend image fails here.
// R30 (gap-hunt #6): env assertions check VALUE SHAPES, not just
// presence - provision TODO placeholders (GIT_COMMIT, brand23,
// backup paths) FAIL by key name at env-preflight time, before any
// fetch; --env-only runs just that preflight (no server needed), so
// a forgotten placeholder is caught before a three-image rebuild,
// not after it. Values are still never printed.
//
// WHY: GET /health returns HTTP 200 even when mail goes to a catcher and
// no backup stamp exists (healthRoutes.ts by design: first deploy must
// start; monitoring must alert on mail.state/backup.state !== 'ok').
// A naive "200 = deployed" check therefore passes silent failures.
// This script asserts the STATES inside the body, fail-loud.
//
// USAGE:
//   node scripts/deploy-verify.mjs --base-url https://<backend-host> [options]
//   node scripts/deploy-verify.mjs --base-url http://127.0.0.1:4402 --deploy \
//        --expect-commit <head> --admin-url https://admin.<domain> \
//        --frontend-url https://<domain> --env-file coolify-env.txt \
//        --backup-env-file backup-job.env
//
// OPTIONS:
//   --base-url <url>          backend origin (or env GA_BASE_URL). Required.
//   --admin-url <url>         admin origin (or GA_ADMIN_URL); its baked
//                             /version.json commit is asserted. Required
//                             under --deploy (missing = FAIL, partial build).
//   --frontend-url <url>      frontend origin (or GA_FRONTEND_URL); same.
//   --health-path <path>      default /health
//   --expect-commit <sha>     commit must prefix-match (either direction)
//   --expect-version <v>      version must equal exactly
//   --allow-catcher-ack       accept mail.state='catcher' ONLY if
//                             catcherAcknowledged=true (named in the batch);
//                             still reported as WARN, never silent
//   --allow-unknown-commit    downgrade commit='unknown' to WARN
//                             (local eye stacks; never for a deploy claim)
//   --backup-max-age-hours N  default 36 (mirrors BC_BACKUP_MAX_AGE_HOURS)
//   --env-file <path>         repeatable; NAME-presence checks only.
//                             Values are never printed (price ruled/setup
//                             are asserted as booleans, not echoed).
//   --backup-env-file <path>  repeatable; the backup JOB env (host
//                             cron / scheduled task, NOT the app env):
//                             BC_BACKUP_CDN_DIR + BC_BACKUP_DIR +
//                             BC_BACKUP_STAMP_FILE must be present
//                             (R27: unset CDN dir = files-less backup
//                             that must never stamp). Without it the
//                             CDN half is WARN-unverified, never
//                             silently assumed.
//   --deploy                  strict gate: requires --expect-commit AND
//                             at least one --env-file AND --admin-url AND
//                             --frontend-url stamps matching the head;
//                             skips become FAIL
//   --timeout-ms N            default 10000
//   --env-only                env-file preflight only: value-shape
//                             assertions (brand23/commit/backup
//                             paths/SMTP), NO fetch, no --base-url
//                             needed. Cannot combine with --deploy.
//   --mail-domain <domain>    R35: also resolve SPF/DKIM/DMARC TXT
//                             records for the sending domain.
//                             Missing/monitor-only records WARN
//                             (never fail) until --require-mail-dns
//                             is passed, so a fresh copy can deploy
//                             before DNS propagates but the gap is
//                             never silent.
//   --dkim-selector <name>    DKIM selector for --mail-domain
//                             (default: default).
//   --require-mail-dns        missing SPF/DKIM/DMARC FAILS the gate
//                             (use once real mail is promised).
//
// EXIT: 0 = all assertions pass (WARNs allowed, printed) |
//       1 = assertion failure | 2 = usage / transport / non-JSON error.
// OUTPUT: one line per check + final JSON summary (machine-readable).
// READ-ONLY: env preflight + single GETs, no auth, no mutation,
// no secret values printed.

import { readFileSync } from 'node:fs'
import { Resolver } from 'node:dns/promises'
import {
  commitShapeMatches,
  isAbsolutePathValue,
  isHexCommit,
  isPlaceholderValue,
  isUsableBrandValue,
} from './deploy-env-lib.mjs'

// The 23 VITE_BC_BRAND_* keys (gap-hunt R23 §B.6), verified by grep at
// head dfb19b6c. VITE_BC_BRAND_EMPTY_FLEET_ (trailing underscore) is a
// dynamic-prefix artifact in source, NOT a 24th key — excluded.
// These are baked into the frontend at BUILD time; /health cannot see
// them, so they are asserted against the env file used for the build.
const BRAND_VARS = [
  'VITE_BC_BRAND_ADDRESS', 'VITE_BC_BRAND_BANNER_SRC', 'VITE_BC_BRAND_CITY',
  'VITE_BC_BRAND_DESCRIPTION_FR', 'VITE_BC_BRAND_EMAIL',
  'VITE_BC_BRAND_EMPTY_FLEET_AR', 'VITE_BC_BRAND_EMPTY_FLEET_EN',
  'VITE_BC_BRAND_EMPTY_FLEET_ES', 'VITE_BC_BRAND_EMPTY_FLEET_FR',
  'VITE_BC_BRAND_FACEBOOK_HREF', 'VITE_BC_BRAND_LOGO_SRC',
  'VITE_BC_BRAND_MAPS_HREF', 'VITE_BC_BRAND_NAME',
  'VITE_BC_BRAND_OG_IMAGE_SRC', 'VITE_BC_BRAND_PHONE_DISPLAY',
  'VITE_BC_BRAND_PHONE_HREF', 'VITE_BC_BRAND_SITE_URL',
  'VITE_BC_BRAND_TAGLINE_EN', 'VITE_BC_BRAND_TAGLINE_FR',
  'VITE_BC_BRAND_TWITTER_DESCRIPTION_FR', 'VITE_BC_BRAND_WHATSAPP_HREF',
  'VITE_BC_BRAND_YOUTUBE_HREF', 'VITE_BC_BRAND_YOUTUBE_LABEL',
]
// Booking perf indexes ensured at boot (databaseHelper REQUIRED_PERF_INDEXES
// at dfb19b6c). /health reports misses as "Booking.<label>"; any such
// entry — or a missing missingPerfIndexes field (pre-R19 build) — fails.
const BOOKING_PERF_LABELS = [
  'booking_supplier_status_deleted_created', 'booking_supplier_payment_due',
  'booking_driver', 'booking_car',
]

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: node scripts/deploy-verify.mjs --base-url <url> [--deploy --expect-commit <sha> --admin-url <url> --frontend-url <url> --env-file <file>...] [--backup-env-file <file>...] [--allow-catcher-ack] [--allow-unknown-commit] [--backup-max-age-hours N] [--health-path /health] [--timeout-ms N]')
  console.log('   or: node scripts/deploy-verify.mjs --env-only --env-file <file>... [--backup-env-file <file>...] [--expect-commit <sha>]')
  console.log('Asserts /health states (db/redis/indexes/mail/backup/disk/baked commit) + admin/frontend baked /version.json commits + frontend private-CDN 404 + robots/sitemap/hreflang/previous-client-asset surface (R31/R33) + AutoRental JSON-LD identity (R32) + admin/frontend brand manifest names (R35) + env value shapes (brand23 non-TODO/price/SMTP-or-ack/backup stamp+paths absolute/GIT_COMMIT hex build arg). Env assertions run BEFORE any fetch; --env-only is that preflight alone. Exit 0 pass / 1 assertion fail / 2 usage-transport. No secret values printed (fail by key name).')
  process.exit(0)
}
const opt = { envFiles: [], backupEnvFiles: [], healthPath: '/health', backupMaxAgeHours: 36, timeoutMs: 10000 }
for (let i = 0; i < args.length; i++) {
  const a = args[i]; const next = () => args[++i]
  if (a === '--base-url') opt.baseUrl = next()
  else if (a === '--admin-url') opt.adminUrl = next()
  else if (a === '--frontend-url') opt.frontendUrl = next()
  else if (a === '--health-path') opt.healthPath = next()
  else if (a === '--expect-commit') opt.expectCommit = next()
  else if (a === '--expect-version') opt.expectVersion = next()
  else if (a === '--allow-catcher-ack') opt.allowCatcherAck = true
  else if (a === '--allow-unknown-commit') opt.allowUnknownCommit = true
  else if (a === '--backup-max-age-hours') opt.backupMaxAgeHours = Number(next())
  else if (a === '--env-file') opt.envFiles.push(next())
  else if (a === '--backup-env-file') opt.backupEnvFiles.push(next())
  else if (a === '--deploy') opt.deploy = true
  else if (a === '--env-only') opt.envOnly = true
  else if (a === '--mail-domain') opt.mailDomain = next()
  else if (a === '--dkim-selector') opt.dkimSelector = next()
  else if (a === '--require-mail-dns') opt.requireMailDns = true
  else if (a === '--timeout-ms') opt.timeoutMs = Number(next())
  else { console.error(`unknown argument: ${a}`); process.exit(2) }
}
opt.baseUrl = opt.baseUrl || process.env.GA_BASE_URL
opt.adminUrl = opt.adminUrl || process.env.GA_ADMIN_URL
opt.frontendUrl = opt.frontendUrl || process.env.GA_FRONTEND_URL
if (opt.envOnly && opt.deploy) { console.error('FAIL usage: --env-only cannot combine with --deploy (env preflight proves no deploy)'); process.exit(2) }
if (!opt.baseUrl && !opt.envOnly) { console.error('FAIL usage: --base-url <url> (or GA_BASE_URL) is required (or --env-only for the env preflight alone)'); process.exit(2) }
if (opt.envOnly && opt.envFiles.length === 0 && opt.backupEnvFiles.length === 0) { console.error('FAIL usage: --env-only requires at least one --env-file or --backup-env-file'); process.exit(2) }
if (opt.deploy && !opt.expectCommit) { console.error('FAIL usage: --deploy requires --expect-commit <sha>'); process.exit(2) }
if (opt.deploy && opt.envFiles.length === 0) { console.error('FAIL usage: --deploy requires at least one --env-file'); process.exit(2) }

const checks = []
const add = (name, result, detail) => { checks.push({ name, result, detail }); console.log(`${result.padEnd(4)} ${name} — ${detail}`) }
const pass = (n, d) => add(n, 'PASS', d)
const fail = (n, d) => add(n, 'FAIL', d)
const warn = (n, d) => add(n, 'WARN', d)
const skip = (n, d) => (opt.deploy ? fail(n, `${d} (required under --deploy)`) : add(n, 'SKIP', d))

const printSummaryAndExit = ({ url = null, httpStatus = null, body = null, versionCommits = {} } = {}) => {
  const failed = checks.filter((c) => c.result === 'FAIL')
  const summary = {
    tool: 'ga-deploy-verify', url, httpStatus,
    verdict: failed.length === 0 ? 'PASS' : 'FAIL',
    counts: {
      pass: checks.filter((c) => c.result === 'PASS').length,
      fail: failed.length,
      warn: checks.filter((c) => c.result === 'WARN').length,
      skip: checks.filter((c) => c.result === 'SKIP').length,
    },
    failedChecks: failed.map((c) => c.name),
    version: body?.version ?? null, commit: body?.commit ?? null,
    adminCommit: versionCommits.admin ?? null, frontendCommit: versionCommits.frontend ?? null,
    checks,
  }
  console.log(JSON.stringify(summary, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

// R31: brand identity shapes the frontend surface checks need
// (name/site/indexable only - values are never printed).
const envBrand = { name: '', siteUrl: '', indexable: true }

const runEnvAssertions = () => {
  // ---- env-file assertions (value SHAPES; values never printed,
  // fail by key name only - R30 gap-hunt #6). Runs BEFORE any fetch
  // so a provision TODO placeholder fails the cheap preflight, not
  // the post-rebuild gate. ----
  const readEnvFiles = (files) => {
    const env = new Map()
    for (const file of files) {
      let text
      try { text = readFileSync(file, 'utf8') } catch { console.error(`FAIL usage: cannot read env file ${file}`); process.exit(2) }
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/)
        if (m) env.set(m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2'))
      }
    }
    return env
  }
  if (opt.envFiles.length === 0) {
    skip('env.brand23', 'no --env-file given; 23 VITE_BC_BRAND_* build keys unchecked')
    skip('env.price', 'no --env-file given; price ruled/setup unchecked')
    skip('env.trio', 'no --env-file given; mail/backup env names unchecked')
  } else {
    const env = readEnvFiles(opt.envFiles)
    envBrand.name = env.get('VITE_BC_BRAND_NAME') || ''
    envBrand.siteUrl = (env.get('VITE_BC_BRAND_SITE_URL') || '').replace(/\/+$/, '')
    envBrand.indexable = String(env.get('VITE_BC_ROBOTS_INDEXABLE') ?? '').trim().toLowerCase() !== 'false'
    const present = (k) => env.has(k) && env.get(k) !== ''
    const missingBrand = BRAND_VARS.filter((k) => !present(k))
    const placeholderBrand = BRAND_VARS.filter((k) => present(k) && !isUsableBrandValue(env.get(k)))
    if (missingBrand.length === 0 && placeholderBrand.length === 0) {
      pass('env.brand23', 'all 23 VITE_BC_BRAND_* present, non-empty, non-TODO (names only reported)')
    } else {
      const parts = []
      if (missingBrand.length) parts.push(`${missingBrand.length}/23 missing or empty: ${missingBrand.join(', ')}`)
      if (placeholderBrand.length) parts.push(`${placeholderBrand.length}/23 still TODO placeholder: ${placeholderBrand.join(', ')}`)
      fail('env.brand23', `${parts.join('; ')} - fill every brand value with this agency identity before building (values not printed)`)
    }
    // Founding price ruling (19 Dec): ruled=true, setup=0, monthly=149.
    // Asserted as booleans — actual values are not echoed.
    const ruled = (env.get('BC_SUBSCRIPTION_PRICE_RULED') ?? '').toLowerCase() === 'true'
    const setup0 = Number(env.get('BC_SUBSCRIPTION_SETUP_MAD')) === 0 && present('BC_SUBSCRIPTION_SETUP_MAD')
    const monthly149 = Number(env.get('BC_SUBSCRIPTION_MONTHLY_MAD')) === 149
    ruled ? pass('env.price.ruled', 'BC_SUBSCRIPTION_PRICE_RULED is true') : fail('env.price.ruled', 'BC_SUBSCRIPTION_PRICE_RULED is not true (missing/false reintroduces the unruled-price class)')
    setup0 ? pass('env.price.setup', 'BC_SUBSCRIPTION_SETUP_MAD is 0 (founding setup waived)') : fail('env.price.setup', 'BC_SUBSCRIPTION_SETUP_MAD is not 0 — founding agencies would be charged a waived setup fee')
    monthly149 ? pass('env.price.monthly', 'BC_SUBSCRIPTION_MONTHLY_MAD is 149') : warn('env.price.monthly', 'BC_SUBSCRIPTION_MONTHLY_MAD is not 149 — confirm this is the ruled founding price for this batch')
    // Deploy env trio (mail / brand / backup): brand above; mail + backup here.
    // Real deploy env (provision pack / compose / Coolify) names the
    // set BC_SMTP_*; SMTP_* is the in-container legacy set. Either
    // complete set passes; a half-filled set fails by name.
    const smtpSets = [
      ['BC_SMTP_HOST', 'BC_SMTP_PORT', 'BC_SMTP_USER', 'BC_SMTP_PASS', 'BC_SMTP_FROM'],
      ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'],
    ]
    // A TODO placeholder SMTP value is not a filled value (a TODO-
    // host blocks the catcher fallback and boot refuses): shape it
    // as missing, by name.
    const smtpFilled = (k) => present(k) && !isPlaceholderValue(env.get(k))
    const missingBySet = smtpSets.map((set) => set.filter((k) => !smtpFilled(k)))
    const completeSet = missingBySet.findIndex((missing) => missing.length === 0)
    const missingSmtp = missingBySet[0].length <= missingBySet[1].length ? missingBySet[0] : missingBySet[1]
    const catcherAck = (env.get('MAIL_CATCHER_ACK') ?? '').toLowerCase()
    if (catcherAck === 'false') fail('env.mail', 'MAIL_CATCHER_ACK=false is forbidden (gap-hunt §B.6: real SMTP or =true, never =false)')
    else if (completeSet >= 0) pass('env.mail', `${smtpSets[completeSet][0].replace(/_HOST$/, '')}_* SMTP set complete (names only)`)
    else if (catcherAck === 'true' && opt.allowCatcherAck) warn('env.mail', `SMTP incomplete (${missingSmtp.join(', ')}) but MAIL_CATCHER_ACK=true explicitly allowed`)
    else fail('env.mail', `SMTP names missing/empty: ${missingSmtp.join(', ')} and no allowed catcher ack`)
    const stampFileBad = present('BC_BACKUP_STAMP_FILE') && !isAbsolutePathValue(env.get('BC_BACKUP_STAMP_FILE'))
    const lastAtBad = present('BC_BACKUP_LAST_AT')
      && (isPlaceholderValue(env.get('BC_BACKUP_LAST_AT')) || Number.isNaN(Date.parse(env.get('BC_BACKUP_LAST_AT'))))
    if (stampFileBad || lastAtBad) {
      fail('env.backup', `${[stampFileBad && 'BC_BACKUP_STAMP_FILE is not an absolute path', lastAtBad && 'BC_BACKUP_LAST_AT is not a parseable timestamp'].filter(Boolean).join('; ')} (names only) - /health backup stamp source is mis-shaped`)
    } else if (present('BC_BACKUP_LAST_AT') || present('BC_BACKUP_STAMP_FILE')) {
      pass('env.backup', 'BC_BACKUP_LAST_AT or BC_BACKUP_STAMP_FILE set with a usable shape (stamp source wired)')
    } else {
      fail('env.backup', 'neither BC_BACKUP_LAST_AT nor BC_BACKUP_STAMP_FILE set — /health backup can never go ok')
    }
    // R29: GIT_COMMIT is the build-arg source for all three baked
    // stamps. A runtime BC_GIT_COMMIT in the env file stamps nothing
    // (compose does not forward it, /health never reads it) - warn so
    // nobody trusts it, and fail when the build arg itself is absent.
    if (!present('GIT_COMMIT')) {
      fail('env.commit', 'GIT_COMMIT missing/empty in env file - images would bake an unknown stamp; set it to the deploy head before building')
    } else if (!isHexCommit(env.get('GIT_COMMIT'))) {
      fail('env.commit', 'GIT_COMMIT is not a 7-64 hex SHA (still the provision TODO placeholder?) - images would bake an unknown stamp; set it to the deploy head before building (value not printed)')
    } else if (opt.expectCommit && !commitShapeMatches(env.get('GIT_COMMIT'), opt.expectCommit)) {
      fail('env.commit', 'GIT_COMMIT does not match --expect-commit - building would stamp a different head than the deploy claim (value not printed)')
    } else {
      pass('env.commit', 'GIT_COMMIT is a hex SHA build arg (stamps backend/admin/frontend images)')
    }
    if (present('BC_GIT_COMMIT')) {
      warn('env.commit.runtimeIgnored', 'BC_GIT_COMMIT is set but ignored since R29 (bake-only stamp); remove it so nobody trusts a runtime claim')
    }
    // R35 (gap-hunt #5b/#5c): currency + timezone must agree across
    // backend and both SPA builds. A mismatch (or a non-default
    // backend value with the SPA side missing, which silently bakes
    // the MAD/Casablanca default) splits money labels / day bounds
    // across the API and FAILS. All-default with SPA keys absent is
    // the pre-R35 env shape: WARN, never silent. Values not printed.
    const backendTz = (env.get('BC_TIMEZONE') || '').trim()
    const viteTz = (env.get('VITE_BC_TIMEZONE') || '').trim()
    if (backendTz && viteTz && backendTz === viteTz) {
      pass('env.timezone', 'BC_TIMEZONE and VITE_BC_TIMEZONE match (backend and SPA day bounds agree)')
    } else if (backendTz && viteTz) {
      fail('env.timezone', 'BC_TIMEZONE and VITE_BC_TIMEZONE differ - backend reports and SPA screens split days differently; set both from one value and rebuild (values not printed)')
    } else if (backendTz && backendTz !== 'Africa/Casablanca') {
      fail('env.timezone', 'BC_TIMEZONE is non-default but VITE_BC_TIMEZONE is missing/empty - SPAs would bake Africa/Casablanca; add VITE_BC_TIMEZONE with the same value and rebuild')
    } else {
      warn('env.timezone', 'BC_TIMEZONE/VITE_BC_TIMEZONE pair not fully set in env file; defaults (Africa/Casablanca) assumed - provision packs emit both')
    }
    const backendCurrency = (env.get('BC_BASE_CURRENCY') || '').trim().toUpperCase()
    const viteCurrencies = ['VITE_BC_CURRENCY', 'VITE_BC_BASE_CURRENCY']
      .map((k) => (env.get(k) || '').trim().toUpperCase())
    const viteCurrencySet = viteCurrencies.filter(Boolean)
    if (backendCurrency && viteCurrencySet.length === 2
      && viteCurrencySet.every((c) => c === backendCurrency)) {
      pass('env.currency', 'BC_BASE_CURRENCY, VITE_BC_CURRENCY and VITE_BC_BASE_CURRENCY match (money labels agree)')
    } else if (viteCurrencySet.some((c) => backendCurrency && c !== backendCurrency)
      || (viteCurrencySet.length === 2 && viteCurrencySet[0] !== viteCurrencySet[1])) {
      fail('env.currency', 'base currency differs across BC_BASE_CURRENCY / VITE_BC_CURRENCY / VITE_BC_BASE_CURRENCY - operator screens would mislabel money; set all three from one value and rebuild (values not printed)')
    } else if (backendCurrency && backendCurrency !== 'MAD' && viteCurrencySet.length < 2) {
      fail('env.currency', 'BC_BASE_CURRENCY is non-MAD but a SPA currency key (VITE_BC_CURRENCY/VITE_BC_BASE_CURRENCY) is missing/empty - that SPA would bake MAD labels; add both with the same value and rebuild')
    } else {
      warn('env.currency', 'base-currency trio not fully set in env file; MAD default assumed - provision packs emit all three')
    }
  }

  // Backup-job env (R27 CDN fail-loud + R28 #3): the job env lives on
  // the host/scheduler, not in the app env, so it is asserted only
  // when supplied — and loudly WARNed as unverified when it is not.
  if (opt.backupEnvFiles.length === 0) {
    warn('env.backupCdn', 'no --backup-env-file given; backup-job BC_BACKUP_CDN_DIR unverified (unset CDN dir = files-less backup that must never stamp, R27). Pass the backup job env file to assert it')
  } else {
    const benv = readEnvFiles(opt.backupEnvFiles)
    const bpresent = (k) => benv.has(k) && benv.get(k) !== ''
    if (!bpresent('BC_BACKUP_CDN_DIR')) {
      fail('env.backupCdn', 'BC_BACKUP_CDN_DIR missing/empty in backup-job env — backup would refuse to stamp (or worse, stamp files-less with --allow-missing-files); set it explicitly (prod: /var/www/cdn/bookcars)')
    } else if (!isAbsolutePathValue(benv.get('BC_BACKUP_CDN_DIR'))) {
      fail('env.backupCdn', 'BC_BACKUP_CDN_DIR is not an absolute path (TODO placeholder or relative?) in backup-job env - the files half would land wherever the job cwd is; set an absolute path (value not printed)')
    } else {
      pass('env.backupCdn', 'BC_BACKUP_CDN_DIR is an absolute path in backup-job env (files half configured, R27)')
    }
    const missingJob = ['BC_BACKUP_DIR', 'BC_BACKUP_STAMP_FILE'].filter((k) => !bpresent(k))
    const misshapedJob = ['BC_BACKUP_DIR', 'BC_BACKUP_STAMP_FILE']
      .filter((k) => bpresent(k) && !isAbsolutePathValue(benv.get(k)))
    if (missingJob.length === 0 && misshapedJob.length === 0) {
      pass('env.backupJob', 'BC_BACKUP_DIR + BC_BACKUP_STAMP_FILE are absolute paths in backup-job env (names only)')
    } else {
      const parts = []
      if (missingJob.length) parts.push(`missing/empty: ${missingJob.join(', ')}`)
      if (misshapedJob.length) parts.push(`not absolute paths (TODO placeholder or relative?): ${misshapedJob.join(', ')}`)
      fail('env.backupJob', `backup-job env ${parts.join('; ')} — scheduled backup cannot write its stamp where /health reads it (values not printed)`)
    }
  }
}
// R35 (gap-hunt #5a): optional SPF/DKIM/DMARC DNS assertion. Mail
// from a fresh client domain without these records lands in spam,
// but DNS is the domain owner's tap and propagation lags deploy -
// so missing records WARN by default and only FAIL under
// --require-mail-dns (once real mail is promised). Read-only TXT
// lookups; record contents are not printed beyond the verdict.
const runMailDnsAssertions = async () => {
  const domain = (opt.mailDomain || '').trim().toLowerCase().replace(/\.$/, '')
  if (!domain) {
    warn('mail.dns', 'SPF/DKIM/DMARC unverified - pass --mail-domain <sending-domain> --dkim-selector <selector> to assert mail-authentication DNS (records + templates: provision checklist step 1)')
    return
  }
  const selector = (opt.dkimSelector || 'default').trim()
  const resolver = new Resolver()
  const txtRecords = async (name) => {
    try {
      const rows = await Promise.race([
        resolver.resolveTxt(name),
        new Promise((_, reject) => { setTimeout(() => reject(new Error('dns timeout')), opt.timeoutMs) }),
      ])
      return rows.map((chunks) => chunks.join(''))
    } catch {
      return []
    }
  }
  const missing = (name, detail) => (opt.requireMailDns ? fail(name, detail) : warn(name, `${detail} (WARN until --require-mail-dns)`))
  const spf = (await txtRecords(domain)).find((r) => /^v=spf1(\s|$)/i.test(r.trim()))
  if (!spf) {
    missing('mail.dns.spf', `no SPF TXT record (v=spf1 ...) at ${domain} - reset/activation mail will land in spam; publish one SPF record listing the SMTP provider include, ending -all`)
  } else if (/\+all(\s|$)/.test(spf)) {
    warn('mail.dns.spf', `SPF at ${domain} ends +all (any host may send as this domain) - tighten to -all once every sender is listed`)
  } else {
    pass('mail.dns.spf', `SPF TXT record present at ${domain}`)
  }
  const dkimName = `${selector}._domainkey.${domain}`
  const dkim = (await txtRecords(dkimName)).find((r) => /v=DKIM1/i.test(r) || /(^|;)\s*p=/.test(r))
  if (!dkim) {
    missing('mail.dns.dkim', `no DKIM TXT record at ${dkimName} - enable signing in the SMTP provider and publish its selector record (v=DKIM1; k=rsa; p=<public-key>)`)
  } else {
    pass('mail.dns.dkim', `DKIM TXT record present at ${dkimName}`)
  }
  const dmarc = (await txtRecords(`_dmarc.${domain}`)).find((r) => /^v=DMARC1(\s|;|$)/i.test(r.trim()))
  if (!dmarc) {
    missing('mail.dns.dmarc', `no DMARC TXT record at _dmarc.${domain} - publish v=DMARC1; p=none; rua=mailto:dmarc@${domain}; adkim=s; aspf=s, then tighten p= after reports`)
  } else if (/p=none(\s|;|$)/i.test(dmarc)) {
    warn('mail.dns.dmarc', `DMARC at _dmarc.${domain} is monitor-only (p=none) - tighten to p=quarantine/reject once aggregate reports show only legitimate senders`)
  } else {
    pass('mail.dns.dmarc', `DMARC TXT record present at _dmarc.${domain} with an enforcing policy`)
  }
}

runEnvAssertions()
await runMailDnsAssertions()
if (opt.envOnly) printSummaryAndExit()

// ---- fetch /health (GET only) ----
const url = opt.baseUrl.replace(/\/+$/, '') + opt.healthPath
let httpStatus = null; let body = null
try {
  const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(opt.timeoutMs), headers: { accept: 'application/json' } })
  httpStatus = res.status
  const text = await res.text()
  try { body = JSON.parse(text) } catch { console.error(`FAIL transport: ${url} returned non-JSON (HTTP ${httpStatus})`); process.exit(2) }
} catch (e) {
  console.error(`FAIL transport: GET ${url} — ${e.cause?.message || e.message}`)
  process.exit(2)
}

// ---- health assertions ----
httpStatus === 200 ? pass('http.status', '200') : fail('http.status', `expected 200, got ${httpStatus} (body status=${body?.status ?? '?'})`)
body?.status === 'ok' ? pass('health.status', 'ok') : fail('health.status', `expected ok, got ${JSON.stringify(body?.status)}`)
body?.db === 'ok' ? pass('health.db', 'ok') : fail('health.db', `expected ok, got ${JSON.stringify(body?.db)}`)
if (body?.redis === 'ok') pass('health.redis', 'ok')
else if (body?.redis === 'disabled') warn('health.redis', 'disabled — rate limiters fail closed without Redis; confirm intentional')
else fail('health.redis', `expected ok, got ${JSON.stringify(body?.redis)}`)

// Indexes: 'unknown' (audit not run) fails — a deploy claim needs 'ok'.
body?.indexes === 'ok' ? pass('indexes.state', 'ok') : fail('indexes.state', `expected ok, got ${JSON.stringify(body?.indexes)}`)
if (!Array.isArray(body?.missingIndexes)) fail('indexes.missingIndexes', 'field absent/not an array — old build, cannot verify')
else if (body.missingIndexes.length === 0) pass('indexes.missingIndexes', '[]')
else fail('indexes.missingIndexes', `missing: ${body.missingIndexes.join(', ')}`)
if (!Array.isArray(body?.missingPerfIndexes)) {
  fail('indexes.missingPerfIndexes', `field absent — pre-R19 build; Booking perf indexes (${BOOKING_PERF_LABELS.join(', ')}) unverifiable`)
} else if (body.missingPerfIndexes.length === 0) pass('indexes.missingPerfIndexes', '[] (all Booking perf indexes present)')
else fail('indexes.missingPerfIndexes', `missing: ${body.missingPerfIndexes.join(', ')}`)

// Mail: the silent-failure core. 200 proves nothing here.
const mail = body?.mail
if (!mail || typeof mail !== 'object') {
  fail('mail.state', 'mail object absent — old build; reset/activation delivery unverifiable')
} else if (mail.state === 'ok') {
  pass('mail.state', 'ok')
  mail.deliversToRealInboxes === true
    ? pass('mail.deliversToRealInboxes', 'true')
    : fail('mail.deliversToRealInboxes', `expected true when state=ok, got ${JSON.stringify(mail.deliversToRealInboxes)}`)
} else if (mail.state === 'catcher' && mail.catcherAcknowledged === true && opt.allowCatcherAck) {
  warn('mail.state', 'catcher + MAIL_CATCHER_ACK=true, explicitly allowed by --allow-catcher-ack — reset mail does NOT reach real inboxes')
} else {
  fail('mail.state', `expected ok, got ${JSON.stringify(mail.state)} (catcherAcknowledged=${JSON.stringify(mail.catcherAcknowledged)}); reset/activation mail not delivered. Fix SMTP or name a catcher ack in the batch + pass --allow-catcher-ack`)
}
if (mail && Array.isArray(mail.warnings) && mail.warnings.length > 0) {
  warn('mail.warnings', `${mail.warnings.length} warning(s) reported by /health — read them before claiming deploy`)
}

// Backup: state + stamp freshness, not just presence.
const backup = body?.backup
if (!backup || typeof backup !== 'object') {
  fail('backup.state', 'backup object absent — old build; backup freshness unverifiable')
} else if (backup.state !== 'ok') {
  fail('backup.state', `expected ok, got ${JSON.stringify(backup.state)} (lastAt=${JSON.stringify(backup.lastAt)}, ageHours=${JSON.stringify(backup.ageHours)}); stamp only after a verified restore drill, never by hand`)
} else {
  pass('backup.state', 'ok')
  const at = Date.parse(backup.lastAt ?? '')
  if (!Number.isFinite(at)) fail('backup.lastAt', `unparsable stamp ${JSON.stringify(backup.lastAt)}`)
  else if (at > Date.now() + 3600000) fail('backup.lastAt', 'stamp >1h in the future — broken clock/job')
  else pass('backup.lastAt', backup.lastAt)
  if (typeof backup.ageHours !== 'number') fail('backup.ageHours', `expected number, got ${JSON.stringify(backup.ageHours)}`)
  else if (backup.ageHours > opt.backupMaxAgeHours) fail('backup.ageHours', `${backup.ageHours}h > max ${opt.backupMaxAgeHours}h`)
  else pass('backup.ageHours', `${backup.ageHours}h <= ${opt.backupMaxAgeHours}h`)
}

// Disk (R28 gap-hunt #5): /health disk.state low/unknown stays
// HTTP 200 by design (first deploy must start) - the gate is here.
// Absent disk object = pre-R28 build, unverifiable: FAIL. 'low'
// FAILs (do not deploy onto a filling disk); 'unknown' FAILs under
// --deploy, WARN otherwise.
const disk = body?.disk
if (!disk || typeof disk !== 'object') {
  fail('disk.state', 'disk object absent — pre-R28 build; free-space state unverifiable')
} else if (disk.state === 'ok') {
  const vols = Array.isArray(disk.volumes) ? disk.volumes.map((v) => `${v.label}:${v.freePct}%`).join(' ') : ''
  pass('disk.state', `ok (${vols})`)
} else if (disk.state === 'low') {
  const vols = Array.isArray(disk.volumes) ? disk.volumes.map((v) => `${v.label}:${v.state}/${v.freePct}%`).join(' ') : ''
  fail('disk.state', `low (${vols}) — free space below threshold (minFreePct=${JSON.stringify(disk.minFreePct)}, minFreeBytes=${JSON.stringify(disk.minFreeBytes)}); free space / prune verified backups before deploying`)
} else if (opt.deploy) {
  fail('disk.state', `expected ok, got ${JSON.stringify(disk.state)} under --deploy — statfs unverifiable on a volume; fix the mount/path before claiming deploy`)
} else {
  warn('disk.state', `unknown — statfs failed for a volume; free space unverified (FAILs under --deploy)`)
}

// Version / head identity.
if (!body?.version || body.version === 'unknown') fail('version', `expected a real version, got ${JSON.stringify(body?.version)}`)
else if (opt.expectVersion && body.version !== opt.expectVersion) fail('version', `expected ${opt.expectVersion}, got ${body.version}`)
else pass('version', body.version)
const commit = typeof body?.commit === 'string' ? body.commit.trim() : ''
if (opt.expectCommit) {
  const want = opt.expectCommit.trim().toLowerCase(); const got = commit.toLowerCase()
  got && got !== 'unknown' && (got.startsWith(want) || want.startsWith(got))
    ? pass('commit', `${commit} matches expected ${opt.expectCommit}`)
    : fail('commit', `expected ${opt.expectCommit}, got ${JSON.stringify(body?.commit)} — wrong/unstamped build (rebuild the image with the GIT_COMMIT build arg; runtime env cannot restamp it)`)
} else if (!commit || commit === 'unknown') {
  opt.allowUnknownCommit
    ? warn('commit', 'unknown (allowed by --allow-unknown-commit; local eye only)')
    : fail('commit', 'unknown — build not stamped (image built without the GIT_COMMIT build arg); pass --expect-commit for a deploy claim')
} else pass('commit', commit)

// Admin/frontend baked stamps (R29 gap-hunt #2): each SPA image
// carries /version.json written at build time from the same
// GIT_COMMIT build arg. Under --deploy both origins are required
// and both stamps must match the expected head - a backend-only
// rebuild (admin/frontend build failed, skipped, or not swapped)
// FAILs here instead of passing on /health alone. A missing file
// (pre-R29 image, 404), non-JSON, wrong component, 'unknown', or a
// wrong SHA are all FAILs, never skips, when the URL is given.
const commitMatches = (got, want) => {
  const g = String(got || '').trim().toLowerCase()
  const w = String(want || '').trim().toLowerCase()
  return Boolean(g && g !== 'unknown' && w && (g.startsWith(w) || w.startsWith(g)))
}
const versionCommits = { admin: null, frontend: null }
const assertVersionStamp = async (component, origin) => {
  const name = `${component}.commit`
  if (!origin) {
    skip(name, `no --${component}-url given; ${component} image stamp unchecked (partial build would pass)`)
    return
  }
  const versionUrl = origin.replace(/\/+$/, '') + '/version.json'
  let status = null; let vbody = null
  try {
    const res = await fetch(versionUrl, { method: 'GET', signal: AbortSignal.timeout(opt.timeoutMs), headers: { accept: 'application/json' } })
    status = res.status
    const text = await res.text()
    try { vbody = JSON.parse(text) } catch { vbody = null }
  } catch (e) {
    fail(name, `GET ${versionUrl} failed (${e.cause?.message || e.message}) - ${component} stamp unverifiable, partial build not proven`)
    return
  }
  const got = typeof vbody?.commit === 'string' ? vbody.commit.trim() : ''
  versionCommits[component] = got || null
  if (status !== 200 || !vbody) {
    fail(name, `GET ${versionUrl} HTTP ${status}${vbody ? '' : ' non-JSON'} - no baked /version.json (pre-R29 or unstamped ${component} image); rebuild it with the GIT_COMMIT build arg`)
  } else if (vbody.component !== component) {
    fail(name, `/version.json component=${JSON.stringify(vbody.component)}, expected ${component} - wrong origin or swapped admin/frontend URLs`)
  } else if (opt.expectCommit) {
    commitMatches(got, opt.expectCommit)
      ? pass(name, `${got} matches expected ${opt.expectCommit}`)
      : fail(name, `expected ${opt.expectCommit}, got ${JSON.stringify(vbody.commit)} - stale/unstamped ${component} image (partial build); rebuild it with the GIT_COMMIT build arg`)
  } else if (!got || got === 'unknown') {
    opt.allowUnknownCommit
      ? warn(name, 'unknown (allowed by --allow-unknown-commit; local eye only)')
      : fail(name, 'unknown - image built without the GIT_COMMIT build arg; pass --expect-commit for a deploy claim')
  } else pass(name, got)
}
await assertVersionStamp('admin', opt.adminUrl)
await assertVersionStamp('frontend', opt.frontendUrl)

// R31 (gap-hunt #1): the storefront must NOT serve the CDN volume.
// The old frontend nginx `location /cdn { alias /var/www/cdn; }`
// made contracts/licences/client+car documents/temp uploads
// unauthenticated static files for anyone who ever saw a filename.
// Probe the private DIRECTORY paths (a nonexistent filename 404s
// on the leaky alias too, so it proves nothing): the fixed nginx
// answers an explicit 404, the alias answers 403/301 for a
// directory, and an SPA-fallback-only image answers 200 shell.
// redirect:'manual' so a 301 directory redirect is seen, not
// followed into a misleading final status.
const assertPrivateCdnClosed = async (origin) => {
  const name = 'frontend.privateCdn'
  if (!origin) {
    skip(name, 'no --frontend-url given; storefront private-CDN exposure unchecked')
    return
  }
  const base = origin.replace(/\/+$/, '')
  const dirs = ['licenses', 'contracts', 'temp', 'client-documents', 'car-documents']
  const bad = []
  for (const dir of dirs) {
    const probeUrl = `${base}/cdn/bookcars/${dir}/`
    try {
      const res = await fetch(probeUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(opt.timeoutMs) })
      await res.text().catch(() => '')
      if (res.status !== 404) bad.push(`${dir}/ HTTP ${res.status}`)
    } catch (e) {
      bad.push(`${dir}/ ${e.cause?.message || e.message}`)
    }
  }
  bad.length
    ? fail(name, `private CDN paths on the storefront do not 404 (${bad.join('; ')}) - the frontend nginx /cdn alias or SPA fallback is exposing the CDN volume (contracts/licences/documents); public media belongs on the API host only`)
    : pass(name, 'private CDN directories 404 on the storefront (licenses/contracts/temp/client-documents/car-documents)')
}
await assertPrivateCdnClosed(opt.frontendUrl)
// R31 (gap-hunt #7): the storefront rank/brand surface. robots.txt
// and sitemap.xml are generated at build time from the brand env;
// the first client's asset files are build-gated to that client
// and must 404 on every other storefront. A pre-R31 image (static
// allow-all robots, no sitemap, /zho-* shipped in every copy)
// fails here instead of passing on version stamps alone.
const assertFrontendSeo = async (origin) => {
  if (!origin) {
    skip('frontend.seo', 'no --frontend-url given; robots/sitemap/brand-asset surface unchecked')
    return
  }
  const base = origin.replace(/\/+$/, '')
  const fetchText = async (path) => {
    try {
      const res = await fetch(base + path, { method: 'GET', signal: AbortSignal.timeout(opt.timeoutMs) })
      return { status: res.status, text: await res.text() }
    } catch (e) {
      return { status: null, text: '', error: e.cause?.message || e.message }
    }
  }
  const robots = await fetchText('/robots.txt')
  if (robots.status !== 200) {
    fail('frontend.robots', `GET ${base}/robots.txt ${robots.status ? `HTTP ${robots.status}` : `failed (${robots.error})`} - generated robots missing (pre-R31 image?); rebuild the frontend`)
  } else if (!envBrand.indexable) {
    /^Disallow:\s*\/$/m.test(robots.text)
      ? pass('frontend.robots', 'indexing held back: disallow-all robots, no sitemap advertised')
      : fail('frontend.robots', 'VITE_BC_ROBOTS_INDEXABLE=false but robots.txt is not disallow-all - rebuild the frontend with the toggle set')
  } else if (robots.text.includes(`Sitemap: ${base}/sitemap.xml`) && /^Disallow:\s*\/checkout$/m.test(robots.text)) {
    pass('frontend.robots', 'robots.txt disallows auth/checkout and advertises the brand sitemap')
  } else {
    fail('frontend.robots', 'robots.txt lacks the brand Sitemap line or the checkout disallow (static allow-all pre-R31 robots?); rebuild the frontend')
  }
  if (envBrand.indexable) {
    const sitemap = await fetchText('/sitemap.xml')
    if (sitemap.status !== 200 || !sitemap.text.includes('<urlset')) {
      fail('frontend.sitemap', `GET ${base}/sitemap.xml ${sitemap.status ? `HTTP ${sitemap.status}` : `failed (${sitemap.error})`} - generated sitemap missing (pre-R31 image?); rebuild the frontend`)
    } else if (!sitemap.text.includes(`<loc>${base}/fr/</loc>`)
      || !sitemap.text.includes(`hreflang="ar" href="${base}/ar/"`)
      || !sitemap.text.includes('hreflang="x-default"')
      || /<loc>[^<]*\/(checkout|sign-in|bookings)/.test(sitemap.text)) {
      fail('frontend.sitemap', 'sitemap.xml does not list language-prefixed public pages with hreflang alternates (R33), or lists auth/checkout routes - rebuild the frontend from the brand env')
    } else {
      pass('frontend.sitemap', 'sitemap.xml lists public pages per language with hreflang alternates on the brand origin only')
    }
  }
  // R32 (gap-hunt #3): AutoRental JSON-LD in the shell, built at
  // build time from the brand env (seoCore buildLocalBusinessJsonLd).
  // Assert it parses, its name/url match the env brand, and it
  // claims nothing the agency never declared (geo, opening hours,
  // rating, price range). Indexing held back = no block at all,
  // with the disallow-all robots. A pre-R32 image (no block) fails.
  const shell = await fetchText('/')
  const ldBlocks = [...shell.text.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1])
  if (!envBrand.indexable) {
    ldBlocks.length === 0
      ? pass('frontend.jsonLd', 'indexing held back: no JSON-LD identity advertised')
      : fail('frontend.jsonLd', 'VITE_BC_ROBOTS_INDEXABLE=false but the shell carries JSON-LD - rebuild the frontend with the toggle set')
  } else if (shell.status !== 200) {
    fail('frontend.jsonLd', `GET ${base}/ ${shell.status ? `HTTP ${shell.status}` : `failed (${shell.error})`} - storefront shell unverifiable for JSON-LD`)
  } else {
    let ld = null
    for (const block of ldBlocks) {
      try {
        const parsed = JSON.parse(block)
        const types = Array.isArray(parsed?.['@type']) ? parsed['@type'] : [parsed?.['@type']]
        if (types.includes('AutoRental') || types.includes('LocalBusiness')) {
          ld = parsed
          break
        }
      } catch { /* unparseable block: counted as missing below */ }
    }
    if (!ld) {
      fail('frontend.jsonLd', 'no parseable AutoRental/LocalBusiness JSON-LD block in the storefront shell (pre-R32 image?); rebuild the frontend from the brand env')
    } else {
      const invented = ['geo', 'openingHours', 'openingHoursSpecification', 'aggregateRating', 'priceRange']
        .filter((key) => key in ld)
      const nameOk = !envBrand.name || ld.name === envBrand.name
      const urlOk = typeof ld.url === 'string' && /^https?:\/\//.test(ld.url)
        && (!/^https?:\/\//.test(envBrand.siteUrl) || ld.url.replace(/\/+$/, '') === envBrand.siteUrl)
      if (invented.length) {
        fail('frontend.jsonLd', `JSON-LD claims undeclared fields (${invented.join(', ')}) - structured data must emit only brand-env identity, never invented geo/hours/rating`)
      } else if (!nameOk) {
        fail('frontend.jsonLd', 'JSON-LD name does not match the env brand name (values not printed) - previous-client identity or stale build; rebuild the frontend')
      } else if (!urlOk) {
        fail('frontend.jsonLd', 'JSON-LD url is missing/not absolute or does not match the env brand site URL (values not printed); rebuild the frontend')
      } else {
        pass('frontend.jsonLd', 'AutoRental JSON-LD parses, name/url match the brand env, no invented geo/hours/rating')
      }
    }
  }
  // R33 (gap-hunt #6): shell hreflang alternates for the home
  // page (App.tsx keeps them current per route). Indexing held
  // back = no alternates advertised, like the JSON-LD block.
  if (!envBrand.indexable) {
    /hreflang=/.test(shell.text)
      ? fail('frontend.hreflang', 'VITE_BC_ROBOTS_INDEXABLE=false but the shell advertises hreflang alternates - rebuild the frontend with the toggle set')
      : pass('frontend.hreflang', 'indexing held back: no hreflang alternates advertised')
  } else if (shell.status !== 200) {
    fail('frontend.hreflang', `GET ${base}/ ${shell.status ? `HTTP ${shell.status}` : `failed (${shell.error})`} - storefront shell unverifiable for hreflang`)
  } else {
    const missing = ['fr', 'en', 'ar', 'es', 'x-default'].filter(
      (lang) => !shell.text.includes(`hreflang="${lang}"`),
    )
    const arHome = shell.text.includes(`hreflang="ar" href="${base}/ar/"`)
    if (missing.length || !arHome) {
      fail('frontend.hreflang', `storefront shell lacks hreflang alternates (${missing.join(', ') || 'ar home href mismatch'}) - pre-R33 image or brand site URL mismatch; rebuild the frontend`)
    } else {
      pass('frontend.hreflang', 'shell carries reciprocal hreflang fr/en/ar/es/x-default alternates')
    }
  }
  if (envBrand.name && !/zho/i.test(envBrand.name)) {
    const leaked = []
    for (const path of ['/zho-logo.png', '/zho-banner.jpg', '/zho-og.jpg']) {
      const res = await fetchText(path)
      if (res.status === 200) leaked.push(path)
    }
    leaked.length === 0
      ? pass('frontend.brand-assets', 'previous-client /zho-* assets 404 on this storefront')
      : fail('frontend.brand-assets', `previous-client assets served on this storefront: ${leaked.join(', ')} - rebuild from a head with build-gated brand assets (R31)`)
  } else if (!envBrand.name) {
    skip('frontend.brand-assets', 'no env brand name given; previous-client asset check needs --env-file')
  }
}
await assertFrontendSeo(opt.frontendUrl)

// R35 (gap-hunt #3): both manifests are brand-templated at
// build time. The admin manifest used to be a static file
// naming the platform in every copy, and the storefront had
// none. Assert each served manifest parses, carries the env
// brand name, and - for a non-platform brand - never carries
// the platform name. Values are not printed on failure.
const assertManifest = async (component, origin) => {
  const name = `${component}.manifest`
  if (!origin) {
    skip(name, `no --${component}-url given; ${component} manifest brand unchecked`)
    return
  }
  const manifestUrl = origin.replace(/\/+$/, '') + '/manifest.json'
  let status = null; let manifest = null
  try {
    const res = await fetch(manifestUrl, { method: 'GET', signal: AbortSignal.timeout(opt.timeoutMs), headers: { accept: 'application/manifest+json, application/json' } })
    status = res.status
    const text = await res.text()
    try { manifest = JSON.parse(text) } catch { manifest = null }
  } catch (e) {
    fail(name, `GET ${manifestUrl} failed (${e.cause?.message || e.message}) - ${component} manifest unverifiable`)
    return
  }
  const manifestName = typeof manifest?.name === 'string' ? manifest.name.trim() : ''
  const shortName = typeof manifest?.short_name === 'string' ? manifest.short_name.trim() : ''
  if (status !== 200 || !manifest || !manifestName) {
    fail(name, `GET ${manifestUrl} HTTP ${status}${manifest ? '' : ' non-JSON'} - no brand-templated manifest (pre-R35 image?); rebuild the ${component}`)
  } else if (envBrand.name && !manifestName.includes(envBrand.name)) {
    fail(name, `${component} manifest name does not carry the env brand name (values not printed) - static/platform manifest or stale build; rebuild the ${component} from the brand env`)
  } else if (envBrand.name && !/gestion auto/i.test(envBrand.name)
    && (/gestion auto/i.test(manifestName) || /gestion auto/i.test(shortName))) {
    fail(name, `${component} manifest still names the platform for a non-platform brand (values not printed) - rebuild the ${component} from the brand env`)
  } else if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    fail(name, `${component} manifest carries no icons - not installable; rebuild the ${component}`)
  } else {
    pass(name, `${component} manifest parses, name carries the brand${envBrand.name ? ' env' : ''}, icons present`)
  }
}
await assertManifest('admin', opt.adminUrl)
await assertManifest('frontend', opt.frontendUrl)

printSummaryAndExit({ url, httpStatus, body, versionCommits })
