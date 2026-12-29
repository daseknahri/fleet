#!/usr/bin/env node
/**
 * R30 — copy-per-client provisioning template (client #2 same-day).
 *
 * Generates everything that can be generated for a new agency
 * deployment of this codebase, so provisioning is "create Coolify
 * app + paste env + DNS + seed" instead of 1-2 days of archaeology:
 *
 *   node scripts/provision-client.mjs \
 *     --slug agency2 --brand "Agency Two" \
 *     --domain agency2.example.com \
 *     --admin-email owner@agency2.example.com \
 *     [--prefix A2] [--out ./provision-agency2] \
 *     [--phone "+212 6 00 00 00 00"] [--whatsapp "+212600000000"] \
 *     [--email contact@agency2.example.com] \
 *     [--address "1 Rue Exemple, 90000 Tanger, Maroc"] [--city Tanger] \
 *     [--logo /agency2-logo.png] [--banner /agency2-banner.jpg] \
 *     [--maps https://maps.app.goo.gl/...] [--youtube https://...] \
 *     [--facebook https://...] [--tagline-fr "..."] [--tagline-en "..."] \
 *     [--empty-fleet-fr "..."] [--empty-fleet-en "..."] \
 *     [--empty-fleet-ar "..."] [--empty-fleet-es "..."]
 *
 * Storefront identity (VITE_BC_BRAND_*) is written in full: values not
 * supplied here become explicit TODO placeholders and the production
 * frontend build FAILS LOUD while any required one is missing/TODO,
 * so a copy can never silently publish another client's identity
 * (the previous hardcode showed the first client's name, phone and
 * WhatsApp on every copy).
 *
 * Output folder (refuses to overwrite):
 *   coolify-env.txt   every env var the stack needs, with fresh
 *                     generated secrets (JWT/cookie/mongo) and
 *                     explicit TODO placeholders for the values only
 *                     the user/client can supply (SMTP, Stripe…).
 *                     Secrets are written to the file ONLY, never
 *                     printed to stdout.
 *   checklist.md      the same-day runbook steps with this client's
 *                     values filled in (DNS, Coolify, seed, backup,
 *                     smoke test, go-live pre-flight).
 *
 * The deployment itself is unchanged: same repo, branch ga-deploy,
 * docker-compose.prod.yml — hosts/brand/prefix are env-driven with
 * production defaults (R30), so no source edit per client.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const parseArgs = (argv) => {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      args[token.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true'
    }
  }
  return args
}

export const validateProvisionArgs = (args) => {
  const errors = []
  if (!args.slug || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(args.slug)) {
    errors.push('--slug is required (lowercase letters, digits, dashes; 2-31 chars)')
  }
  if (!args.brand || args.brand.trim().length < 2) {
    errors.push('--brand is required (the agency/platform name shown to customers)')
  }
  if (!args.domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(args.domain)) {
    errors.push('--domain is required (storefront host, e.g. agency2.example.com)')
  }
  if (!args['admin-email'] || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(args['admin-email'])) {
    errors.push('--admin-email is required (platform admin / contact inbox)')
  }
  if (args.prefix && !/^[A-Za-z0-9]{1,8}$/.test(args.prefix)) {
    errors.push('--prefix must be 1-8 letters/digits (document-number prefix)')
  }
  // Brand identity checks: supplied values must be usable as-is on
  // the public storefront, and another client's identity must never
  // ride along in a copy (ZHO is the current client, not a default).
  const digits = (v) => String(v || '').replace(/\D/g, '')
  if (args.phone && (digits(args.phone).length < 9 || digits(args.phone).length > 15)) {
    errors.push('--phone must carry 9-15 digits (public storefront phone)')
  }
  if (args.whatsapp && (digits(args.whatsapp).length < 9 || digits(args.whatsapp).length > 15)) {
    errors.push('--whatsapp must carry 9-15 digits (public WhatsApp number)')
  }
  if (args.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(args.email)) {
    errors.push('--email must be a valid public contact email')
  }
  for (const key of ['maps', 'youtube', 'facebook']) {
    if (args[key] && !/^https:\/\/[^\s]+$/.test(args[key])) {
      errors.push(`--${key} must be an https:// URL`)
    }
  }
  for (const key of ['logo', 'banner']) {
    if (args[key] && !/^(https:\/\/[^\s]+|\/[^\s]+)$/.test(args[key])) {
      errors.push(`--${key} must be an https:// URL or a /public path shipped with the frontend`)
    }
  }
  const brandIsZho = /zho/i.test(args.brand || '')
  if (!brandIsZho) {
    const leaked = Object.entries(args)
      .filter(([, v]) => /zho/i.test(String(v)) || digits(v).includes('665671263'))
      .map(([k]) => `--${k}`)
    if (leaked.length > 0) {
      errors.push(`brand values still carry the previous client identity (${leaked.join(', ')}): replace them with this agency's own`)
    }
  }
  return errors
}

const secret = () => randomBytes(32).toString('hex')

export const buildProvisionFiles = (args, secrets = {}) => {
  const slug = args.slug
  const brand = args.brand.trim()
  const domain = args.domain.toLowerCase()
  const adminEmail = args['admin-email']
  const prefix = (args.prefix || 'GA').toUpperCase()
  const apiHost = `https://api.${domain}`
  const adminHost = `https://admin.${domain}`
  const frontendHost = `https://${domain}`
  const cookieDomain = domain.split('.').slice(-2).join('.')
  const brandDigits = (v) => String(v || '').replace(/\D/g, '')
  const phoneDisplay = (args.phone || '').trim()
  const whatsappDigits = brandDigits(args.whatsapp || args.phone)
  const brandEmail = (args.email || adminEmail).trim()
  const city = (args.city || '').trim()
  const taglineFr = (args['tagline-fr'] || `Location de voitures${city ? ` \u00e0 ${city}` : ' au Maroc'}`).trim()
  const taglineEn = (args['tagline-en'] || `Car rental${city ? ` in ${city}` : ' in Morocco'}`).trim()
  // R6 truth: stamp the empty-fleet copy in all four storefront
  // languages (provision previously stamped none, so ar/es visitors
  // of a fresh copy got the French fallback until someone noticed).
  // Defaults mirror brandCore.resolveBrand's city-aware wording;
  // Arabic needs a native check before it is treated as final.
  const emptyFleetFr = (args['empty-fleet-fr'] || `Nos v\u00e9hicules arrivent bient\u00f4t${city ? ` \u00e0 ${city}` : ''}. Contactez-nous sur WhatsApp pour conna\u00eetre les disponibilit\u00e9s et les tarifs.`).trim()
  const emptyFleetEn = (args['empty-fleet-en'] || `Our vehicles are coming soon${city ? ` to ${city}` : ''}. Message us on WhatsApp for availability and rates.`).trim()
  const emptyFleetAr = (args['empty-fleet-ar'] || `سياراتنا قادمة قريبًا${city ? ` إلى ${city}` : ''}. تواصل معنا عبر WhatsApp لمعرفة التوفر والأسعار.`).trim()
  const emptyFleetEs = (args['empty-fleet-es'] || `Nuestros vehículos llegan pronto${city ? ` a ${city}` : ''}. Escríbanos por WhatsApp para disponibilidad y tarifas.`).trim()
  const jwtSecret = secrets.jwtSecret || secret()
  const cookieSecret = secrets.cookieSecret || secret()
  const mongoPassword = secrets.mongoPassword || secret()

  const env = [
    `# Coolify env for client "${slug}" (${brand}) — generated by scripts/provision-client.mjs`,
    '# Paste into the new Coolify application (Production). Lines marked',
    '# TODO need a value only the user/client can supply; everything else',
    '# is ready. Generated secrets live ONLY in this file: move them into',
    '# Coolify, then delete this folder copy.',
    '',
    '# --- identity / hosts (R30 env-driven, no source edit) ---',
    `BC_WEBSITE_NAME=${brand}`,
    `VITE_BC_WEBSITE_NAME=${brand}`,
    `BC_DOCUMENT_PREFIX=${prefix}`,
    `BC_API_HOST=${apiHost}`,
    `VITE_BC_API_HOST=${apiHost}`,
    `BC_ADMIN_HOST=${adminHost}`,
    `BC_FRONTEND_HOST=${frontendHost}`,
    `BC_AUTH_COOKIE_DOMAIN=${cookieDomain}`,
    `BC_ADMIN_EMAIL=${adminEmail}`,
    `BC_CONTACT_EMAIL=${adminEmail}`,
    `VITE_BC_CONTACT_EMAIL=${adminEmail}`,
    '',
    '# --- storefront brand identity (VITE_BC_BRAND_*, build-time) ---',
    '# EVERY required value must be this agency\'s own before deploy:',
    '# the production frontend build fails loud while any is missing',
    '# or still TODO, so the previous client identity can never leak',
    '# onto this storefront. Logo/banner files must ship in',
    '# frontend/public/ (or be https URLs) in the deployed build.',
    `VITE_BC_BRAND_NAME=${brand}`,
    `VITE_BC_BRAND_TAGLINE_FR=${taglineFr}`,
    `VITE_BC_BRAND_TAGLINE_EN=${taglineEn}`,
    `VITE_BC_BRAND_DESCRIPTION_FR=${brand} \u2014 ${taglineFr}.`,
    `VITE_BC_BRAND_ADDRESS=${(args.address || 'TODO-agency-address').trim()}`,
    `VITE_BC_BRAND_CITY=${city || 'TODO-agency-city'}`,
    `VITE_BC_BRAND_PHONE_DISPLAY=${phoneDisplay || 'TODO-agency-phone'}`,
    `VITE_BC_BRAND_PHONE_HREF=${phoneDisplay ? `tel:+${brandDigits(phoneDisplay)}` : 'TODO-agency-phone'}`,
    `VITE_BC_BRAND_WHATSAPP_HREF=${whatsappDigits ? `https://wa.me/${whatsappDigits}?text=${encodeURIComponent(`Bonjour ${brand}, je veux louer une voiture. Dates: \u2026 / Ville: \u2026`)}` : 'TODO-agency-whatsapp'}`,
    `VITE_BC_BRAND_EMAIL=${brandEmail}`,
    `VITE_BC_BRAND_MAPS_HREF=${(args.maps || '').trim()}`,
    `VITE_BC_BRAND_YOUTUBE_HREF=${(args.youtube || '').trim()}`,
    'VITE_BC_BRAND_YOUTUBE_LABEL=',
    `VITE_BC_BRAND_FACEBOOK_HREF=${(args.facebook || '').trim()}`,
    `VITE_BC_BRAND_SITE_URL=${frontendHost}`,
    `VITE_BC_BRAND_LOGO_SRC=${(args.logo || 'TODO-agency-logo').trim()}`,
    `VITE_BC_BRAND_BANNER_SRC=${(args.banner || 'TODO-agency-banner').trim()}`,
    'VITE_BC_BRAND_OG_IMAGE_SRC=',
    `VITE_BC_BRAND_EMPTY_FLEET_FR=${emptyFleetFr}`,
    `VITE_BC_BRAND_EMPTY_FLEET_EN=${emptyFleetEn}`,
    `VITE_BC_BRAND_EMPTY_FLEET_AR=${emptyFleetAr}`,
    `VITE_BC_BRAND_EMPTY_FLEET_ES=${emptyFleetEs}`,
    '',
    '# --- generated secrets (unique to this client, never reuse) ---',
    `BC_JWT_SECRET=${jwtSecret}`,
    `BC_COOKIE_SECRET=${cookieSecret}`,
    `SERVICE_PASSWORD_MONGO=${mongoPassword}`,
    '',
    '# --- deploy commit (set to the ga-deploy head before each redeploy) ---',
    'GIT_COMMIT=TODO-set-to-ga-deploy-head',
    'BC_GIT_COMMIT=TODO-set-to-ga-deploy-head',
    '',
    '# --- payments: OFF until real credentials exist (cash/wire/WhatsApp first) ---',
    'BC_STRIPE_ENABLED=false',
    'BC_PAYPAL_ENABLED=false',
    'BC_RECAPTCHA_ENABLED=false',
    '# TODO when enabling: BC_STRIPE_SECRET_KEY, BC_STRIPE_WEBHOOK_SECRET,',
    '# BC_PAYPAL_CLIENT_ID/SECRET, BC_RECAPTCHA_SECRET (user supplies, in Coolify only)',
    '',
    '# --- email: catcher until real SMTP (reset/activation reach nobody before) ---',
    '# TODO replace every TODO- value below with the real SMTP account',
    '# (user supplies in Coolify only), then set BC_SMTP_MODE=real.',
    'BC_SMTP_HOST=TODO-smtp-host',
    'BC_SMTP_PORT=587',
    'BC_SMTP_USER=TODO-smtp-user',
    'BC_SMTP_PASS=TODO-smtp-pass',
    `BC_SMTP_FROM=no-reply@${domain}`,
    '',
    '# --- business defaults ---',
    'BC_BASE_CURRENCY=MAD',
    'BC_DEFAULT_LANGUAGE=fr',
    'BC_TIMEZONE=Africa/Casablanca',
    'BC_WHATSAPP_CLAIM_EXPIRY_DAYS=7',
    '',
    '# --- commercial P0: subscription cash ledger (warn-only by default) ---',
    '# Founding price ruled for the start (19 Dec 2026): 149 MAD/mo, setup',
    '# waived for the first agencies (0). Matches the code defaults;',
    '# pinned against them by test (r23ApprovalNotifyEnv20261229).',
    'BC_SUBSCRIPTION_MONTHLY_MAD=149',
    'BC_SUBSCRIPTION_SETUP_MAD=0',
    'BC_SUBSCRIPTION_TRIAL_DAYS=30',
    'BC_SUBSCRIPTION_GRACE_DAYS=14',
    'BC_SUBSCRIPTION_ENFORCEMENT=warn',
    'BC_SUBSCRIPTION_PRICE_RULED=true',
    '# TODO invoicing entity (real values only, never invented; empty',
    '# until the entity exists, SaaS invoices stay non-fiscal records):',
    'BC_PLATFORM_ENTITY_NAME=',
    'BC_PLATFORM_ENTITY_ICE=',
    'BC_PLATFORM_ENTITY_RC=',
    'BC_PLATFORM_ENTITY_IF=',
    'BC_PLATFORM_ENTITY_PATENTE=',
    'BC_PLATFORM_ENTITY_ADDRESS=',
    'BC_PLATFORM_ENTITY_CITY=',
    'BC_PLATFORM_ACCOUNT_HOLDER=',
    'BC_PLATFORM_BANK_NAME=',
    'BC_PLATFORM_RIB=',
    'BC_BACKUP_LAST_AT=',
    '# BC_SMTP_MODE=catcher until real SMTP, then real. BC_LEGAL_REVIEWED after legal review.',
    'BC_SMTP_MODE=catcher',
    'BC_LEGAL_REVIEWED=false',
    '',
  ].join('\n')

  const checklist = [
    `# Provisioning checklist — ${brand} (${slug})`,
    '',
    'Target: same day. Owner: agent, except the steps marked USER.',
    '',
    '## 1. DNS (USER or registrar access)',
    `- [ ] A/AAAA or CNAME for \`${domain}\`, \`api.${domain}\`, \`admin.${domain}\` -> the VPS`,
    '- [ ] Wait for propagation before first deploy (TLS issuance needs it)',
    '',
    '## 2. Coolify application',
    '- [ ] New application from the fleet repo, branch `ga-deploy`, compose `docker-compose.prod.yml`',
    `- [ ] Domains: frontend \`${frontendHost}\`, admin \`${adminHost}\`, api \`${apiHost}\``,
    '- [ ] Paste `coolify-env.txt` into Production env; set GIT_COMMIT/BC_GIT_COMMIT to the ga-deploy head',
    '- [ ] Confirm hosted CI is green on ga-deploy for that commit (R30 gate) before deploying',
    '- [ ] Deploy ONCE on a green-green host gate; verify `/health` commit + storefront/admin 200',
    '',
    '## 3. Seed the agency (no TEST data on a paying client)',
    '- [ ] Fill EVERY `VITE_BC_BRAND_*` value in Coolify env with THIS agency identity (no TODO left) and ship its logo/banner files; the production build fails loud until then - that is the guard, do not bypass it',
    '- [ ] Create the supplier/agency account with the real agency name (never the seed name); a new agency is created HIDDEN from the public storefront by default',
    '- [ ] Publish only when setup + go-live checklist pass: admin supplier form, "Published on the public website" toggle ON (same toggle hides it again, reversible)',
    '- [ ] Each car starts unlisted too: turn on "Listed in search results" per car when its photos/price/papers are ready',
    '- [ ] Real WhatsApp number + RIB, fiscal identity (ICE/RC/IF/patente), insurance list the agency actually sells',
    '- [ ] Locations, fleet, prices, deposit rule; staff accounts with roles (money-confirm: Manager+Accountant)',
    '- [ ] Typed login test as owner + one staff role, fresh browser, phone width',
    '',
    '## 4. Backups + monitoring',
    '- [ ] Daily backup job for THIS stack (mongo + cdn + logs), off-host copy, hash verified',
    '- [ ] One restore drill into a throwaway database before go-live',
    '- [ ] Coolify env exported to the dated off-host backup (env is part of the restore)',
    '',
    '## 5. Smoke test (the money path, end to end)',
    '- [ ] Public search -> booking (pay-later) -> staff notification received (in-app + email if SMTP live)',
    '- [ ] WhatsApp declaration -> staff notification + dashboard queue count -> confirm -> balance updates',
    '- [ ] Cash session open/close, invoice issue (prefix ' + prefix + '-), contract PDF',
    '- [ ] Reports: fleet occupancy + monthly value load with the seeded data',
    '',
    '## 6. Go-live pre-flight',
    '- [ ] No TEST strings anywhere public; test supplier not listed',
    '- [ ] Real SMTP live (BC_SMTP_* filled, BC_SMTP_MODE=real) or signup hidden until it is',
    '- [ ] Real contact email in BC_CONTACT_EMAIL + VITE_BC_CONTACT_EMAIL (never .local/test; pre-flight blocks)',
    '- [ ] Legal pages match the real cancellation/payment model',
    '- [ ] Subscription terms + first invoice issued (manual collection is fine at first)',
    '- [ ] Admin Go-live page: zero blocking failures (TEST/WhatsApp/RIB/SMTP/contact-email/entity) or owner-signed exceptions',
    '- [ ] Admin Billing: licence record created (trial), enforcement stays warn until owner rules enforce',
    '',
  ].join('\n')

  return { env, checklist }
}

const main = () => {
  const args = parseArgs(process.argv.slice(2))
  const errors = validateProvisionArgs(args)
  if (errors.length > 0) {
    console.error(errors.map((e) => `error: ${e}`).join('\n'))
    console.error('usage: node scripts/provision-client.mjs --slug <slug> --brand "<name>" --domain <host> --admin-email <email> [--prefix XX] [--out <dir>] [--phone "+212..."] [--whatsapp "+212..."] [--email <public email>] [--address "..."] [--city <city>] [--logo /logo.png] [--banner /banner.jpg] [--maps <https url>] [--youtube <https url>] [--facebook <https url>]')
    process.exit(2)
  }
  const outDir = args.out || join(process.cwd(), `provision-${args.slug}`)
  if (existsSync(outDir)) {
    console.error(`error: output folder already exists: ${outDir} (refusing to overwrite generated secrets)`)
    process.exit(2)
  }
  const { env, checklist } = buildProvisionFiles(args)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'coolify-env.txt'), env, { mode: 0o600 })
  writeFileSync(join(outDir, 'checklist.md'), checklist)
  console.log(`provisioning pack written to ${outDir}`)
  console.log('coolify-env.txt contains generated secrets — move it into Coolify, then delete the local copy.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
