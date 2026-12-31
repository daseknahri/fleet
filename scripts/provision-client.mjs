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
 *     [--empty-fleet-ar "..."] [--empty-fleet-es "..."] \
 *     [--twitter-description-fr "..."] [--cookie-domain example.co.ma] \
 *     [--currency MAD] [--timezone Africa/Casablanca]
 *
 * Storefront identity (VITE_BC_BRAND_*) is written in full: values not
 * supplied here become explicit TODO placeholders and the production
 * frontend build FAILS LOUD while any required one is missing/TODO,
 * so a copy can never silently publish another client's identity
 * (the previous hardcode showed the first client's name, phone and
 * WhatsApp on every copy).
 *
 * Output folder (refuses to overwrite):
 *   coolify-env.txt   every env var the stack needs, with a fresh
 *                     generated mongo password and explicit TODO
 *                     placeholders for the values only the user/client
 *                     can supply (brand identity, deploy commit).
 *                     JWT/cookie secrets are NOT generated here: compose
 *                     wires them from Coolify's SERVICE_BASE64_64_JWT /
 *                     SERVICE_BASE64_64_COOKIE magic vars, so a value
 *                     invented in this file would be dead text that
 *                     rotates nothing (R24 gap-hunt #3). Mail ships as
 *                     an acknowledged catcher (empty BC_SMTP_* +
 *                     MAIL_CATCHER_ACK=true) so the pack boots as
 *                     written; real SMTP is checklist step 2, BEFORE
 *                     the first deploy (R24 gap-hunt #2).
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

export const KNOWN_FLAGS = [
  'slug', 'brand', 'domain', 'admin-email', 'prefix', 'out',
  'phone', 'whatsapp', 'email', 'address', 'city', 'logo', 'banner',
  'maps', 'youtube', 'facebook', 'tagline-fr', 'tagline-en',
  'empty-fleet-fr', 'empty-fleet-en', 'empty-fleet-ar', 'empty-fleet-es',
  'twitter-description-fr', 'cookie-domain', 'currency', 'timezone',
]

/**
 * Strict flag parsing (R24 gap-hunt #11): an unknown/misspelled flag
 * (--whatsap), a duplicate flag, a flag with no value, or a stray
 * positional argument FAILS LOUD instead of silently producing a pack
 * with TODOs where the operator thought they supplied a value.
 */
export const parseArgs = (argv) => {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) {
      throw new Error(`unexpected argument "${token}" (expected --flag value pairs)`)
    }
    const name = token.slice(2)
    if (!KNOWN_FLAGS.includes(name)) {
      throw new Error(`unknown flag --${name} (known flags: ${KNOWN_FLAGS.map((f) => `--${f}`).join(' ')})`)
    }
    if (Object.prototype.hasOwnProperty.call(args, name)) {
      throw new Error(`duplicate flag --${name} (supply it once)`)
    }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`flag --${name} needs a value`)
    }
    args[name] = value
    i += 1
  }
  return args
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

/** Hostname with real labels: rejects a..com, -.com, -x.com, x-.com. */
export const isValidDomain = (domain) => {
  const host = String(domain || '').trim().toLowerCase()
  if (host.length < 4 || host.length > 253 || host.endsWith('.')) return false
  const labels = host.split('.')
  if (labels.length < 2) return false
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return false
  return labels.every((label) => DOMAIN_LABEL.test(label))
}

/**
 * Public-suffix second levels (co.ma, com.ma, co.uk, com.au, ...):
 * a two-label "domain" like co.ma is a public suffix, never a cookie
 * domain (browsers reject it, or it would be shared by every .co.ma
 * tenant). The registrable domain under one carries three labels.
 */
const PUBLIC_SUFFIX_SECOND_LEVELS = ['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'sch', 'mil', 'nom', 'info']

export const isPublicSuffix = (host) => {
  const labels = String(host || '').trim().toLowerCase().split('.')
  return labels.length === 2
    && labels[1].length === 2
    && PUBLIC_SUFFIX_SECOND_LEVELS.includes(labels[0])
}

/**
 * Cookie domain for a storefront host: the registrable domain, so
 * api./admin./storefront share the auth cookie without leaking it to
 * a public suffix. agency.example.co.ma -> example.co.ma (never
 * co.ma); agency.example.com -> example.com; example.co.ma stays
 * example.co.ma.
 */
export const cookieDomainForDomain = (domain) => {
  const labels = String(domain || '').trim().toLowerCase().split('.')
  if (labels.length <= 2) return labels.join('.')
  const lastTwo = labels.slice(-2).join('.')
  return isPublicSuffix(lastTwo) ? labels.slice(-3).join('.') : lastTwo
}

export const validateProvisionArgs = (args) => {
  const errors = []
  for (const key of Object.keys(args)) {
    if (!KNOWN_FLAGS.includes(key)) {
      errors.push(`unknown flag --${key} (known flags: ${KNOWN_FLAGS.map((f) => `--${f}`).join(' ')})`)
    }
  }
  // Env-file injection guard (R24 gap-hunt #11): every value lands on
  // its own KEY=value line in coolify-env.txt, which the operator
  // pastes into Coolify. A CR/LF/NUL in a client-supplied string
  // would inject arbitrary extra env vars; a leading # would comment
  // the value out in dotenv-style parsers. Reject, never sanitise
  // silently into a different identity than the client supplied.
  for (const [key, value] of Object.entries(args)) {
    const text = String(value ?? '')
    if (/[\r\n\0]/.test(text)) {
      errors.push(`--${key} must not contain line breaks (env-file injection guard)`)
    } else if (text.trim().startsWith('#')) {
      errors.push(`--${key} must not start with # (env-file injection guard)`)
    }
  }
  if (!args.slug || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(args.slug)) {
    errors.push('--slug is required (lowercase letters, digits, dashes; 2-31 chars)')
  }
  if (!args.brand || args.brand.trim().length < 2) {
    errors.push('--brand is required (the agency/platform name shown to customers)')
  }
  if (!args.domain || !isValidDomain(args.domain)) {
    errors.push('--domain is required (storefront host, e.g. agency2.example.com; real labels only, no a..com / -.com)')
  }
  if (args['cookie-domain']) {
    const cookieDomain = String(args['cookie-domain']).trim().toLowerCase()
    const domain = String(args.domain || '').trim().toLowerCase()
    if (!isValidDomain(cookieDomain) || isPublicSuffix(cookieDomain)) {
      errors.push('--cookie-domain must be a registrable domain, never a public suffix like co.ma')
    } else if (domain && domain !== cookieDomain && !domain.endsWith(`.${cookieDomain}`)) {
      errors.push('--cookie-domain must be the storefront domain or a parent of it')
    }
  }
  if (!args['admin-email'] || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(args['admin-email'])) {
    errors.push('--admin-email is required (platform admin / contact inbox)')
  }
  if (args.prefix && !/^[A-Za-z0-9]{1,8}$/.test(args.prefix)) {
    errors.push('--prefix must be 1-8 letters/digits (document-number prefix)')
  }
  // R35 (gap-hunt #5b/#5c): one currency + one timezone value feeds
  // backend AND both SPA builds, so money labels and day bounds can
  // never diverge across the API on a non-default copy.
  if (args.currency && !/^[A-Za-z]{3}$/.test(args.currency.trim())) {
    errors.push('--currency must be a 3-letter ISO 4217 code (e.g. MAD, EUR, USD)')
  }
  if (args.timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: args.timezone.trim() })
    } catch {
      errors.push('--timezone must be a valid IANA timezone name (e.g. Africa/Casablanca, Europe/Paris)')
    }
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
  const cookieDomain = (args['cookie-domain'] || cookieDomainForDomain(domain)).trim().toLowerCase()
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
  // Only the mongo + redis passwords are generated here. JWT/cookie secrets
  // come from Coolify magic vars (SERVICE_BASE64_64_JWT/COOKIE) via
  // compose; generating BC_JWT_SECRET/BC_COOKIE_SECRET lines here
  // produced dead text whose "rotation" rotated nothing (R24 #3).
  // A legacy secrets.jwtSecret/cookieSecret argument is ignored.
  const mongoPassword = secrets.mongoPassword || secret()
  // R28: Redis requires auth in prod compose; the pack emits the
  // per-client password (hex = URL-safe in BC_REDIS_URL).
  const redisPassword = secrets.redisPassword || secret()
  const descriptionFr = `${brand} \u2014 ${taglineFr}.`
  const twitterDescriptionFr = (args['twitter-description-fr'] || descriptionFr).trim()
  const whatsappFromPhone = !args.whatsapp && Boolean(args.phone)
  const currency = (args.currency || 'MAD').trim().toUpperCase()
  const timezone = (args.timezone || 'Africa/Casablanca').trim()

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
    `BC_CONTACT_EMAIL=${brandEmail}`,
    `VITE_BC_CONTACT_EMAIL=${brandEmail}`,
    '',
    '# --- storefront brand identity (VITE_BC_BRAND_*, build-time) ---',
    '# EVERY required value must be this agency\'s own before deploy:',
    '# the production frontend build fails loud while any is missing',
    '# or still TODO, so the previous client identity can never leak',
    '# onto this storefront. Logo/banner default to the neutral',
    '# generic placeholders shipped in frontend/public/ (R31: never',
    '# the previous client files, which are build-gated to that',
    '# client); replace with this agency artwork in frontend/public/',
    '# (or https URLs) before go-live - the build fails loud on a',
    '# local asset path with no shipped file.',
    `VITE_BC_BRAND_NAME=${brand}`,
    `VITE_BC_BRAND_TAGLINE_FR=${taglineFr}`,
    `VITE_BC_BRAND_TAGLINE_EN=${taglineEn}`,
    `VITE_BC_BRAND_DESCRIPTION_FR=${descriptionFr}`,
    `VITE_BC_BRAND_TWITTER_DESCRIPTION_FR=${twitterDescriptionFr}`,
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
    `VITE_BC_BRAND_LOGO_SRC=${(args.logo || '/brand-logo.svg').trim()}`,
    `VITE_BC_BRAND_BANNER_SRC=${(args.banner || '/brand-banner.svg').trim()}`,
    'VITE_BC_BRAND_OG_IMAGE_SRC=/cover.png',
    `VITE_BC_BRAND_EMPTY_FLEET_FR=${emptyFleetFr}`,
    `VITE_BC_BRAND_EMPTY_FLEET_EN=${emptyFleetEn}`,
    `VITE_BC_BRAND_EMPTY_FLEET_AR=${emptyFleetAr}`,
    `VITE_BC_BRAND_EMPTY_FLEET_ES=${emptyFleetEs}`,
    '# R31: robots.txt/sitemap.xml are generated at build time from',
    '# VITE_BC_BRAND_SITE_URL (public pages only, auth/checkout',
    '# disallowed). Indexable by default; set false to hold a',
    '# pre-launch copy out of Google (disallow-all, no sitemap).',
    'VITE_BC_ROBOTS_INDEXABLE=true',
    '# R33: browser error reporting (Sentry) ships DARK - empty DSN',
    '# means no handlers and no network in either SPA. To turn it on,',
    '# paste this client\'s own frontend/admin DSNs in Coolify env and',
    '# rebuild (build-time values); never reuse another client\'s DSN.',
    'VITE_BC_SENTRY_DSN_FRONTEND=',
    'VITE_BC_SENTRY_DSN_ADMIN=',
    '# R33: storefront language routes /fr /en /ar /es + hreflang;',
    '# default language is the x-default target.',
    'VITE_BC_DEFAULT_LANGUAGE=fr',
    '# R33: analytics ships DISABLED for a new client. The privacy',
    '# and cookie pages are generated from these values, so they',
    '# disclose exactly what loads. To measure this storefront,',
    '# create the agency OWN Histats counter (set ENABLED=true,',
    '# COUNTER_ID and HOSTNAMES=this domain) and/or its own GA4',
    '# property (GOOGLE_ANALYTICS_ENABLED=true + real G- id), then',
    '# rebuild. Never reuse another client counter/id.',
    'VITE_BC_HISTATS_ENABLED=false',
    'VITE_BC_HISTATS_COUNTER_ID=',
    'VITE_BC_HISTATS_HOSTNAMES=',
    'VITE_BC_GOOGLE_ANALYTICS_ENABLED=false',
    'VITE_BC_GOOGLE_ANALYTICS_ID=',
    '',
    '# --- generated secret (unique to this client, never reuse) ---',
    '# JWT/cookie secrets are NOT in this file on purpose: compose wires',
    '# BC_JWT_SECRET/BC_COOKIE_SECRET from Coolify magic vars',
    '# SERVICE_BASE64_64_JWT / SERVICE_BASE64_64_COOKIE, which Coolify',
    '# generates for this app. Do not add BC_JWT_SECRET/BC_COOKIE_SECRET',
    '# lines here (compose would ignore them); rotate by regenerating',
    '# the magic vars in Coolify + redeploy (sessions are invalidated).',
    `SERVICE_PASSWORD_MONGO=${mongoPassword}`,
    '# R28: authenticated Redis - compose wires this into both the',
    '# redis --requirepass and the backend BC_REDIS_URL. Keep it hex',
    '# (URL-safe); rotate in Coolify + redeploy, both sides move.',
    `SERVICE_PASSWORD_REDIS=${redisPassword}`,
    '',
    '# --- deploy commit (set to the ga-deploy head BEFORE each redeploy) ---',
    '# R29 bake-only stamp: GIT_COMMIT is a BUILD arg for all three',
    '# images (backend .build-commit, admin/frontend /version.json).',
    '# Editing it and restarting without a rebuild restamps nothing;',
    '# there is no runtime commit env to set (BC_GIT_COMMIT is ignored).',
    'GIT_COMMIT=TODO-set-to-ga-deploy-head',
    '# R33 rollback retention: images are tagged per deploy head as',
    '# GA_IMAGE_PREFIX-{backend,admin,frontend}:GA_IMAGE_TAG. Set',
    '# GA_IMAGE_TAG to the SAME head as GIT_COMMIT before every',
    '# redeploy so the previous head stays on the host for',
    '# scripts/rollback.mjs (docs/rollback-runbook.md). Leaving it',
    '# at latest overwrites the only copy and retains nothing.',
    `GA_IMAGE_PREFIX=ga-${slug}`,
    'GA_IMAGE_TAG=latest',
    '',
    '# --- payments: OFF until real credentials exist (cash/wire/WhatsApp first) ---',
    'BC_STRIPE_ENABLED=false',
    'BC_PAYPAL_ENABLED=false',
    'BC_RECAPTCHA_ENABLED=false',
    '# TODO when enabling: BC_STRIPE_SECRET_KEY, BC_STRIPE_WEBHOOK_SECRET,',
    '# BC_PAYPAL_CLIENT_ID/SECRET, BC_RECAPTCHA_SECRET (user supplies, in Coolify only)',
    '',
    '# --- email: acknowledged catcher until real SMTP (boots as written) ---',
    '# Empty BC_SMTP_* + MAIL_CATCHER_ACK=true is the compose contract:',
    '# compose substitutes the internal mailpit catcher and production',
    '# boots with /health mail.state=catcher. Reset/activation mail is',
    '# captured on-host and reaches NOBODY in this state. Checklist',
    '# step 2 (BEFORE first deploy): either fill every BC_SMTP_* below',
    '# with the real account (user supplies in Coolify only), set',
    '# BC_SMTP_MODE=real and DELETE the MAIL_CATCHER_ACK line (never set',
    '# it to false), or explicitly keep the catcher and hide signup.',
    '# Never leave a TODO- host here: a non-empty host blocks the',
    '# mailpit fallback and production refuses to boot (R24 #2).',
    'BC_SMTP_HOST=',
    'BC_SMTP_PORT=',
    'BC_SMTP_USER=',
    'BC_SMTP_PASS=',
    'BC_SMTP_FROM=',
    'BC_SMTP_MODE=catcher',
    'MAIL_CATCHER_ACK=true',
    '',
    '# --- business defaults ---',
    '# R35: ONE currency + ONE timezone for backend and both SPA',
    '# builds. Changing one side only mislabels money / splits day',
    '# bounds across the API; deploy-verify asserts the pairs match.',
    '# A change after first deploy needs a rebuild (VITE_* are',
    '# build-time), not just a restart.',
    `BC_BASE_CURRENCY=${currency}`,
    `VITE_BC_CURRENCY=${currency}`,
    `VITE_BC_BASE_CURRENCY=${currency}`,
    'BC_DEFAULT_LANGUAGE=fr',
    `BC_TIMEZONE=${timezone}`,
    `VITE_BC_TIMEZONE=${timezone}`,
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
    'BC_SUBSCRIPTION_CURRENCY=MAD',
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
    '# Backup truth for /health: the backup job writes the ISO stamp of',
    '# the last verified restore drill to BC_BACKUP_STAMP_FILE (on the',
    '# backend_logs volume, not the public CDN volume) so /health flips',
    '# to backup.state=ok with no redeploy; BC_BACKUP_LAST_AT is the',
    '# manual alternative (needs a redeploy to change).',
    'BC_BACKUP_LAST_AT=',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    'BC_BACKUP_MAX_AGE_HOURS=36',
    '# R33 health watchdog recipient for backup/disk/mail alerts;',
    '# empty = agency owner account, then BC_ADMIN_EMAIL.',
    'BC_HEALTH_ALERT_EMAIL=',
    '# BC_LEGAL_REVIEWED=true only after legal review of the client terms.',
    'BC_LEGAL_REVIEWED=false',
    '',
  ].join('\n')

  const checklist = [
    `# Provisioning checklist \u2014 ${brand} (${slug})`,
    '',
    'Target: same day. Owner: agent, except the steps marked USER.',
    'Order matters: SMTP (step 2) and brand identity (step 3) are',
    'settled BEFORE the first deploy (step 3) \u2014 the pack boots as',
    'written in acknowledged-catcher mode, but reset/activation mail',
    'reaches nobody until real SMTP replaces the catcher.',
    '',
    '## 1. DNS (USER or registrar access)',
    `- [ ] A/AAAA or CNAME for \`${domain}\`, \`api.${domain}\`, \`admin.${domain}\` -> the VPS`,
    '- [ ] Wait for propagation before first deploy (TLS issuance needs it)',
    '- [ ] Mail authentication DNS (R35, USER/registrar; do this with the SMTP decision in step 2, BEFORE promising reset/activation mail - without these records a fresh client domain lands in spam):',
    `  - SPF (one TXT record only at ${domain}; merge every sender into it, never publish two SPF records): \`v=spf1 include:<smtp-provider-spf-include> -all\` - replace the include with the exact mechanism the SMTP provider gives you (e.g. include:_spf.example-provider.com); use ~all only while testing, -all once every sender is listed`,
    `  - DKIM (TXT at <selector>._domainkey.${domain}; selector + public key come from the SMTP provider console, never invented): \`v=DKIM1; k=rsa; p=<public-key-from-provider>\` - enable signing in the provider with that selector, and the From domain (BC_SMTP_FROM) must align with ${domain}`,
    `  - DMARC (TXT at _dmarc.${domain}): start monitor-only \`v=DMARC1; p=none; rua=mailto:dmarc@${domain}; adkim=s; aspf=s\` (create the dmarc@ mailbox/alias first so reports land somewhere read), then tighten to p=quarantine and finally p=reject once aggregate reports show only legitimate senders passing`,
    `  - Verify after propagation: \`node scripts/deploy-verify.mjs --env-only --env-file <coolify-env.txt> --mail-domain ${domain} --dkim-selector <selector>\` (WARN while records are missing/monitor-only; add --require-mail-dns to fail the gate once mail is promised)`,
    '',
    '## 2. SMTP decision BEFORE deploy (USER supplies the account)',
    '- [ ] Preferred: real SMTP ready \u2014 in Coolify env fill BC_SMTP_HOST/PORT/USER/PASS/FROM (deliverable From on this domain), set BC_SMTP_MODE=real and DELETE the MAIL_CATCHER_ACK line (never set it to false: any non-empty value unlocks catcher defaults, then boot refuses)',
    '- [ ] Or explicitly keep the acknowledged catcher for first boot (empty BC_SMTP_* + BC_SMTP_MODE=catcher + MAIL_CATCHER_ACK=true as generated): stack boots, /health mail.state=catcher, password-reset/activation mail is captured on-host and delivered to NOBODY \u2014 signup stays hidden until real SMTP lands',
    '- [ ] Never paste a TODO- SMTP host: a non-empty placeholder blocks the mailpit fallback and production refuses to boot',
    '',
    '## 3. Coolify application + first deploy',
    '- [ ] New application from the fleet repo, branch `ga-deploy`, compose `docker-compose.prod.yml`',
    `- [ ] Domains: frontend \`${frontendHost}\`, admin \`${adminHost}\`, api \`${apiHost}\``,
    '- [ ] Paste `coolify-env.txt` into Production env; set GIT_COMMIT (build arg, bake-only stamp for backend/admin/frontend) to the ga-deploy head before deploying (replace the TODO placeholder; a runtime commit env stamps nothing since R29)',
    '- [ ] Apply the step-2 SMTP decision to the pasted env before deploying',
    '- [ ] Fill EVERY `VITE_BC_BRAND_*` value (all 23, incl. EMPTY_FLEET_AR/ES and TWITTER_DESCRIPTION_FR) with THIS agency identity, no TODO/empty left; logo/banner/OG default to the neutral generic placeholders (/brand-logo.svg, /brand-banner.svg, /cover.png) - replace them with this agency artwork shipped in frontend/public/ (or https URLs) before go-live, the production build fails loud on a local asset path with no shipped file and on any /zho-* asset in a non-ZHO build \u2014 that is the guard, do not bypass it. Socials the agency truly lacks: record the exception, scripts/deploy-verify.mjs brand23 will flag them',
    '- [ ] Verify by NAME only (never print values) that Coolify generated SERVICE_BASE64_64_JWT, SERVICE_BASE64_64_COOKIE, SERVICE_PASSWORD_MONGO and SERVICE_PASSWORD_REDIS for this app; JWT/cookie secrets live there, not in coolify-env.txt',
    '- [ ] Health watchdog (R33): backup stale/missing, disk low and mail catcher/missing mail the agency owner (or BC_HEALTH_ALERT_EMAIL when set) once per state per 24h with a recovery mail - confirm that inbox is read by a human; a missing backup stamp alerts after a 60-minute first-deploy grace, then daily',
    `- [ ] Verify BC_ADMIN_EMAIL is this client's admin inbox and BC_CONTACT_EMAIL the public contact inbox; BC_AUTH_COOKIE_DOMAIN is \`${cookieDomain}\` (registrable domain, never a public suffix like co.ma)`,
    '- [ ] Confirm hosted CI is green on ga-deploy for that commit (R30 gate) before deploying',
    `- [ ] Indexing call (R31): VITE_BC_ROBOTS_INDEXABLE=true ships generated /robots.txt (auth/checkout disallowed) + /sitemap.xml (public pages on ${frontendHost}); set it false BEFORE building if this copy must stay out of Google until launch (disallow-all robots, no sitemap advertised) - flipping it later is a rebuild, not a runtime toggle`,
    `- [ ] Analytics call (R33): the pack ships Histats + Google Analytics DISABLED and the privacy/cookie pages disclose exactly that. If this agency wants audience measurement, create ITS OWN Histats counter and/or GA4 property, set VITE_BC_HISTATS_* / VITE_BC_GOOGLE_ANALYTICS_* in Coolify env BEFORE building (never another client counter/id), then after deploy open ${frontendHost}/privacy and /cookie-policy and confirm they name exactly the providers enabled - no more, no less`,
    `- [ ] Structured data (R32): view-source ${frontendHost}/ carries one application/ld+json AutoRental block whose name/url/telephone/address are THIS agency identity from the brand env (deploy-verify frontend.jsonLd asserts name/url and that no geo/opening-hours/rating was invented); the block is omitted entirely when VITE_BC_ROBOTS_INDEXABLE=false - never hand-add geo coordinates, opening hours or ratings the agency has not declared`,
    '- [ ] Error reporting (R33): VITE_BC_SENTRY_DSN_FRONTEND/ADMIN ship empty = dark (no browser error reporting, no network). Only fill them with THIS client\'s own Sentry DSNs (user supplies the account) and rebuild; a DSN from another client sends this agency\'s crashes to the wrong project',
    `- [ ] Language routes (R33): ${frontendHost}/fr/, /en/, /ar/ and /es/ each render that language, /sitemap.xml lists every public page per language with hreflang alternates, and the shell carries hreflang fr/en/ar/es/x-default (deploy-verify frontend.sitemap + frontend.hreflang assert both); unprefixed links keep working`,
    `- [ ] Rollback retention (R33): GA_IMAGE_PREFIX=ga-${slug} and GA_IMAGE_TAG set to the SAME head as GIT_COMMIT before deploying, so this head\'s backend/admin/frontend images stay on the host; before the NEXT deploy run scripts/rollback.mjs retain for the then-current head (docs/rollback-runbook.md). A batch with a data migration is not rollback-safe - name it in the deploy record`,
    '- [ ] Deploy ONCE on a green-green host gate; verify `/health` commit + admin/frontend `/version.json` commits all equal the ga-deploy head (a stale one means that image did not rebuild/swap - partial build, not a deploy)',
    '- [ ] Schema migrations (R35 ledger): from the repo checkout with BC_DB_URI pointing at THIS stack database, run `node backend/migrations/run.mjs` (dry-run default: lists pending vs applied, writes nothing), read the plan, then `node backend/migrations/run.mjs --apply --confirm <database-name-as-printed>`; the SchemaMigration ledger records name/hash/appliedAt and a re-run is a no-op. Repeat dry-run + apply on every update batch that ships a migration, on every client copy - a hash mismatch refuses loud (never edit an applied migration; add a new one). Baseline entries for the two 2026-12-04 one-off scripts are recorded, not re-executed',
    `- [ ] Run the deploy gate from the repo checkout: \`node scripts/deploy-verify.mjs --base-url ${apiHost} --deploy --expect-commit <ga-deploy head> --admin-url ${adminHost} --frontend-url ${frontendHost} --env-file <coolify-env.txt as pasted> --backup-env-file <backup-job env file from step 5>\` (health mail/backup/disk/indexes/baked commit + admin/frontend /version.json baked commits + env value-shape assertions brand23 non-TODO/price-ruled/BC_SMTP-or-ack/backup-stamp+paths absolute/GIT_COMMIT hex + backup-job BC_BACKUP_CDN_DIR; run \`node scripts/deploy-verify.mjs --env-only --env-file <coolify-env.txt> --backup-env-file <backup-job env> --expect-commit <ga-deploy head>\` BEFORE building so a forgotten TODO placeholder fails the cheap preflight, not the post-rebuild gate; exit 0 required - missing/stale admin or frontend stamp fails, partial build is not a deploy); add --allow-catcher-ack ONLY if step 2 explicitly kept the catcher`,
    '',
    '## 4. Seed the agency (no TEST data on a paying client)',
    '- [ ] Create the supplier/agency account with the real agency name (never the seed name); a new agency is created HIDDEN from the public storefront by default',
    `- [ ] Spot-check the private CDN is closed on THIS storefront (R31): \`curl -s -o /dev/null -w '%{http_code}' ${frontendHost}/cdn/bookcars/licenses/\` and the same for contracts/, temp/, client-documents/, car-documents/ must all print 404 (403/301/200 means the frontend is serving the CDN volume - contracts/licences/documents unauthenticated; deploy-verify frontend.privateCdn asserts the same). Public car/avatar images must still load from the API host`,
  '- [ ] Publish only when setup + go-live checklist pass: admin supplier form, "Published on the public website" toggle ON (same toggle hides it again, reversible)',
    '- [ ] Each car starts unlisted too: turn on "Listed in search results" per car when its photos/price/papers are ready',
    '- [ ] Real WhatsApp number + RIB, fiscal identity (ICE/RC/IF/patente), insurance list the agency actually sells',
    ...(whatsappFromPhone
      ? ['- [ ] WARNING: no --whatsapp was supplied, so the storefront WhatsApp link reuses the phone number \u2014 verify that number is WhatsApp-capable (a landline makes a dead wa.me link) or replace VITE_BC_BRAND_WHATSAPP_HREF']
      : []),
    '- [ ] Locations, fleet, prices, deposit rule; staff accounts with roles (money-confirm: Manager+Accountant)',
    '- [ ] Typed login test as owner + one staff role, fresh browser, phone width',
    '',
    '## 5. Backups + monitoring',
    '- [ ] Daily backup job for THIS stack (mongo + cdn + logs), off-host copy, hash verified. Backup-job env (the scheduled task/host cron env, NOT coolify-env.txt - the app itself only reads the stamp):',
    '  BC_DB_URI=<this stack mongo URI, from the Coolify secret - never paste it into this checklist>',
    '  BC_BACKUP_DIR=/backups',
    '  BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
    '  BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    '  BC_BACKUP_OPLOG=true',
    '  BC_BACKUP_DOCKER_NETWORK=<compose-network>',
    '- [ ] Backup command (nightly, repo checkout on the host; docker variant + volume mounts in docs/backup-restore-runbook.md): `node scripts/backup.mjs` with the env above. BC_BACKUP_CDN_DIR unset or the CDN dir missing FAILS the run and never stamps (R27) - `--allow-missing-files` is only a deliberate ack that a backup has no files half, never the scheduled default',
    '- [ ] Prove the job can run before scheduling it: `node scripts/backup.mjs --preflight` with the backup-job env above (config + lock + free-space checks, no dump/stamp; a stale .backup.lock from a killed run is taken over loudly, a live lock or low disk fails non-zero - R28)',
    '- [ ] One backup drill into a throwaway database before go-live (`node scripts/backup.mjs --drill-only <backupDir>` re-hashes every manifest file entry and re-stamps only on an exact match)',
    '- [ ] One REAL restore drill before go-live (R30): exercise `scripts/restore.mjs` execute itself, only into a throwaway Mongo + temp CDN - set BC_RESTORE_DRILL_DB_URI (throwaway instance, SAME db name as the backup; never the live URI) + BC_RESTORE_DRILL_CDN_DIR (temp dir, never the live CDN) + BC_RESTORE_DRILL_SNAPSHOT_DIR (temp), run `node scripts/restore-drill.mjs <backupDir>` (plan + preflight, writes nothing; refuses if the drill target equals the live target in this shell), then re-run with `--execute --confirm \'<backup>@<targetDb>@<targetHost>+<cdnDir>\'` exactly as printed; inspect the pre-restore snapshot dir, verify counts/hashes passed, then delete the throwaway database, temp CDN, and snapshot dir by hand. First real restore execution must be this drill, not a disaster',
    '- [ ] Backup job writes the drill-verified ISO stamp to BC_BACKUP_STAMP_FILE (/bookcars/backend/logs/backup-last-at.txt on the backend_logs volume) so /health backup.state=ok with no redeploy; until then /health honestly reports backup missing/stale',
    '- [ ] Coolify env exported to the dated off-host backup (env is part of the restore)',
    '',
    '## 6. Smoke test (the money path, end to end)',
    '- [ ] Public search -> booking (pay-later) -> staff notification received (in-app + email if SMTP live)',
    '- [ ] WhatsApp declaration -> staff notification + dashboard queue count -> confirm -> balance updates',
    '- [ ] Cash session open/close, invoice issue (prefix ' + prefix + '-), contract PDF',
    '- [ ] Reports: fleet occupancy + monthly value load with the seeded data',
    '',
    '## 7. Go-live pre-flight',
    '- [ ] No TEST strings anywhere public; test supplier not listed',
    `- [ ] Previous-client assets absent (R31): GET ${frontendHost}/zho-logo.png, /zho-banner.jpg and /zho-og.jpg all 404 on this storefront (deploy-verify asserts this from the env brand name); GET /robots.txt carries the Sitemap line for ${frontendHost}/sitemap.xml (or disallow-all when indexing is held back) and /sitemap.xml lists only public pages`,
    '- [ ] Real SMTP live (BC_SMTP_* filled, BC_SMTP_MODE=real, MAIL_CATCHER_ACK deleted) or signup hidden until it is; /health mail.state=ok before promising email',
    '- [ ] Real contact email in BC_CONTACT_EMAIL + VITE_BC_CONTACT_EMAIL (never .local/test; pre-flight blocks)',
    '- [ ] Legal pages match the real cancellation/payment model; BC_LEGAL_REVIEWED=true only after that review',
    '- [ ] Platform entity/RIB env (BC_PLATFORM_*) filled with real values or SaaS invoices stay non-fiscal records',
    '- [ ] Subscription terms + first invoice issued (manual collection is fine at first)',
    '- [ ] Admin Go-live page: zero blocking failures (TEST/WhatsApp/RIB/SMTP/contact-email/entity) or owner-signed exceptions',
    '- [ ] Admin Billing: licence record created (trial), enforcement stays warn until owner rules enforce',
    '',
  ].join('\n')

  return { env, checklist }
}

const main = () => {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exit(2)
  }
  const errors = validateProvisionArgs(args)
  if (errors.length > 0) {
    console.error(errors.map((e) => `error: ${e}`).join('\n'))
    console.error('usage: node scripts/provision-client.mjs --slug <slug> --brand "<name>" --domain <host> --admin-email <email> [--prefix XX] [--out <dir>] [--phone "+212..."] [--whatsapp "+212..."] [--email <public email>] [--address "..."] [--city <city>] [--logo /logo.png] [--banner /banner.jpg] [--maps <https url>] [--youtube <https url>] [--facebook <https url>] [--tagline-fr <text>] [--tagline-en <text>] [--empty-fleet-fr <text>] [--empty-fleet-en <text>] [--empty-fleet-ar <text>] [--empty-fleet-es <text>] [--twitter-description-fr <text>] [--cookie-domain <registrable domain>] [--currency MAD] [--timezone Africa/Casablanca]')
    process.exit(2)
  }
  const outDir = args.out || join(process.cwd(), `provision-${args.slug}`)
  if (existsSync(outDir)) {
    console.error(`error: output folder already exists: ${outDir} (refusing to overwrite the generated mongo password)`)
    process.exit(2)
  }
  const { env, checklist } = buildProvisionFiles(args)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'coolify-env.txt'), env, { mode: 0o600 })
  writeFileSync(join(outDir, 'checklist.md'), checklist)
  console.log(`provisioning pack written to ${outDir}`)
  console.log('coolify-env.txt contains the generated mongo password \u2014 move it into Coolify, then delete the local copy.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
