#!/usr/bin/env node
/**
 * R33 (gap-hunt #7) - rollback to the retained previous images.
 *
 * Before R33 docker-compose.prod.yml built backend/admin/frontend
 * with no image names, so undoing a bad deploy meant checking out
 * the previous head and rebuilding all three images on the small
 * VPS under incident pressure. Now compose names the images
 *   ${GA_IMAGE_PREFIX:-gestionauto}-backend:${GA_IMAGE_TAG:-latest}
 *   ${GA_IMAGE_PREFIX:-gestionauto}-admin:${GA_IMAGE_TAG:-latest}
 *   ${GA_IMAGE_PREFIX:-gestionauto}-frontend:${GA_IMAGE_TAG:-latest}
 * and a deploy sets GA_IMAGE_TAG (and GIT_COMMIT, same value) to
 * the deploy head, so every head's three images stay on the host
 * under their own tag. Rollback is then a retarget + restart
 * with --no-build: no rebuild, no source checkout.
 *
 * This script is the operator surface for that mechanism:
 *   node scripts/rollback.mjs plan    --to <prevHead> [--prefix ga-agency2]
 *   node scripts/rollback.mjs retain  --tag <head>    [--prefix ga-agency2]
 *   node scripts/rollback.mjs prune-plan --keep <cur>,<prev> [--prefix ...]
 *   node scripts/rollback.mjs drill   --from <cur> --to <prev> [--prefix ...]
 *
 * Everything is a DRY RUN by default: the exact commands are
 * printed and nothing runs. Execution needs --execute plus an
 * explicit --confirm naming the target, e.g.
 *   node scripts/rollback.mjs plan --to abc1234 --prefix ga-agency2 \
 *     --execute --confirm abc1234@ga-agency2
 * prune-plan NEVER executes (image deletion stays a human hand
 * after a soak, per docs/rollback-runbook.md).
 *
 * Safety shape: plans never contain `down`, volume removal,
 * `--build` on rollback, or a prune of the rollback target.
 * Schema/data migrations are forward-only - a batch that
 * migrated data may not be rollback-safe at all; the runbook
 * names that call, this script cannot make it.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const ROLLBACK_SERVICES = ['bc-backend', 'bc-admin', 'bc-frontend']
const SERVICE_SUFFIX = { 'bc-backend': 'backend', 'bc-admin': 'admin', 'bc-frontend': 'frontend' }

export const DEFAULT_IMAGE_PREFIX = 'gestionauto'

/** Image prefix: lowercase docker-name safe, per-stack unique. */
export const validateImagePrefix = (prefix) => {
  const value = String(prefix || DEFAULT_IMAGE_PREFIX).trim()
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(value)) {
    throw new Error(`invalid image prefix "${value}": lowercase letters/digits/._- only`)
  }
  return value
}

/**
 * Image tag for a deploy head. `latest`/`unknown` are refused as
 * a rollback/retain target: they name whatever built last, which
 * is exactly the ambiguity retention exists to remove.
 */
export const validateImageTag = (tag, label = 'tag') => {
  const value = String(tag || '').trim()
  if (!value) {
    throw new Error(`missing ${label}: pass the deploy head the images were tagged with`)
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(value)) {
    throw new Error(`invalid ${label} "${value}": docker tag characters only`)
  }
  if (['latest', 'unknown'].includes(value.toLowerCase())) {
    throw new Error(`refusing ${label} "${value}": rollback targets must name one retained head, never a floating tag`)
  }
  return value
}

export const imageNames = (prefix, tag) => {
  const cleanPrefix = validateImagePrefix(prefix)
  const cleanTag = validateImageTag(tag)
  return ROLLBACK_SERVICES.map((service) => ({
    service,
    image: `${cleanPrefix}-${SERVICE_SUFFIX[service]}:${cleanTag}`,
  }))
}

/**
 * The rollback plan: prove the three retained images exist,
 * retarget GA_IMAGE_TAG (+ GIT_COMMIT for consistency) and
 * restart the app services WITHOUT building. Mongo/redis/
 * mailpit and every volume are untouched.
 */
export const buildRollbackPlan = ({ prefix = DEFAULT_IMAGE_PREFIX, to, composeFile = 'docker-compose.prod.yml' } = {}) => {
  const cleanPrefix = validateImagePrefix(prefix)
  const target = validateImageTag(to, '--to')
  const images = imageNames(cleanPrefix, target)
  const env = { GA_IMAGE_PREFIX: cleanPrefix, GA_IMAGE_TAG: target, GIT_COMMIT: target }
  const steps = [
    ...images.map(({ image }) => ({
      label: `retained image exists: ${image}`,
      command: ['docker', 'image', 'inspect', image],
      env: {},
    })),
    {
      label: `restart app services on retained ${target} images (no build)`,
      command: ['docker', 'compose', '-f', composeFile, 'up', '-d', '--no-build', ...ROLLBACK_SERVICES],
      env,
    },
  ]
  return {
    kind: 'rollback',
    prefix: cleanPrefix,
    to: target,
    composeFile,
    env,
    steps,
    verify: [
      'GET /health on the API host: commit must equal the rollback target',
      'GET /version.json on admin + frontend: commit must equal the rollback target',
      `node scripts/deploy-verify.mjs --base-url <api> --deploy --expect-commit ${target} --admin-url <admin> --frontend-url <frontend> --env-file <coolify-env.txt> --backup-env-file <backup-job env>`,
      'Set GA_IMAGE_TAG + GIT_COMMIT to the rollback target in Coolify env too, or the next Coolify redeploy rebuilds the bad head',
    ],
    caveats: [
      'Forward-only data: if the bad batch ran a schema/data migration, the previous code may not read the migrated data - that batch is not rollback-safe, restore from backup instead (docs/rollback-runbook.md)',
      'Env changes shipped with the bad batch stay changed until reverted in Coolify env',
    ],
  }
}

/**
 * Retain plan, run BEFORE a deploy (or right after a good one):
 * prove the current head's images exist under their head tag and
 * alias them `previous`, so the rollback target is discoverable
 * even if the head value is lost. The head tag itself is the
 * retention; `previous` is only a pointer.
 */
export const buildRetainPlan = ({ prefix = DEFAULT_IMAGE_PREFIX, tag } = {}) => {
  const cleanPrefix = validateImagePrefix(prefix)
  const head = validateImageTag(tag, '--tag')
  const images = imageNames(cleanPrefix, head)
  const steps = []
  for (const { service, image } of images) {
    const alias = `${cleanPrefix}-${SERVICE_SUFFIX[service]}:previous`
    steps.push({
      label: `retained image exists: ${image}`,
      command: ['docker', 'image', 'inspect', image],
      env: {},
    })
    steps.push({
      label: `alias ${image} as ${alias}`,
      command: ['docker', 'image', 'tag', image, alias],
      env: {},
    })
  }
  return {
    kind: 'retain',
    prefix: cleanPrefix,
    tag: head,
    steps,
    verify: [`docker images '${cleanPrefix}-*' shows ${head} and previous tags for backend/admin/frontend`],
    caveats: [
      'If an inspect step fails, the deploy was not tagged with its head (GA_IMAGE_TAG unset = latest overwritten): retention starts at the NEXT tagged deploy, there is nothing to roll back to yet',
    ],
  }
}

/**
 * Prune plan: which tags WOULD be removed keeping current +
 * previous. Plan-only by design; the operator deletes by hand
 * after the soak. `previous` and `latest` aliases are kept.
 */
export const buildPrunePlan = ({ prefix = DEFAULT_IMAGE_PREFIX, keep = [], existingTags = [] } = {}) => {
  const cleanPrefix = validateImagePrefix(prefix)
  const keepTags = new Set([
    ...keep.map((tag) => validateImageTag(tag, '--keep')),
    'previous',
    'latest',
  ])
  const remove = []
  for (const entry of existingTags) {
    const text = String(entry || '').trim()
    const match = text.match(new RegExp(`^${cleanPrefix}-(backend|admin|frontend):(.+)$`))
    if (match && !keepTags.has(match[2])) {
      remove.push(text)
    }
  }
  return {
    kind: 'prune-plan',
    prefix: cleanPrefix,
    keep: [...keepTags],
    remove: remove.sort(),
    steps: remove.sort().map((image) => ({
      label: `would remove ${image} (plan only, never executed by this script)`,
      command: ['docker', 'image', 'rm', image],
      env: {},
    })),
    verify: ['After any manual prune: docker images shows current + previous heads for all three services'],
    caveats: ['Never prune the previous head before the current head has soaked and a newer previous exists'],
  }
}

/**
 * Drill plan: the full A -> B -> rollback-to-A sequence as a
 * dry run, asserting the rollback half contains no build. This
 * is the seeded-stack proof shape; running it for real needs a
 * throwaway stack, never production (runbook).
 */
export const buildDrillPlan = ({ prefix = DEFAULT_IMAGE_PREFIX, from, to, composeFile = 'docker-compose.prod.yml' } = {}) => {
  const current = validateImageTag(from, '--from')
  const target = validateImageTag(to, '--to')
  if (current === target) {
    throw new Error('drill --from and --to must differ')
  }
  const rollback = buildRollbackPlan({ prefix, to: target, composeFile })
  const builds = rollback.steps.filter((step) => step.command.includes('--build')
    || (step.command[0] === 'docker' && step.command[1] === 'build'))
  if (builds.length) {
    throw new Error('rollback plan must never build')
  }
  return {
    kind: 'drill',
    prefix: rollback.prefix,
    from: current,
    to: target,
    sequence: [
      `1. Deploy head ${target} tagged: GA_IMAGE_TAG=${target} GIT_COMMIT=${target} docker compose -f ${composeFile} up -d --build ${ROLLBACK_SERVICES.join(' ')} (seeded stack only)`,
      `2. Retain it: node scripts/rollback.mjs retain --tag ${target} --prefix ${rollback.prefix}`,
      `3. Deploy head ${current} the same way (GA_IMAGE_TAG=${current} GIT_COMMIT=${current})`,
      `4. Roll back with the plan below (dry-run first, then --execute --confirm ${target}@${rollback.prefix} on the seeded stack)`,
      `5. Prove it: /health + admin/frontend /version.json report ${target}, deploy-verify passes with --expect-commit ${target}`,
    ],
    rollback,
  }
}

const formatStep = (step) => {
  const envPrefix = Object.entries(step.env || {})
    .map(([key, value]) => `${key}=${value}`)
    .join(' ')
  return `${envPrefix ? `${envPrefix} ` : ''}${step.command.join(' ')}`
}

export const formatPlan = (plan) => {
  const lines = []
  if (plan.kind === 'drill') {
    lines.push(`ROLLBACK DRILL (dry-run) prefix=${plan.prefix} from=${plan.from} to=${plan.to}`)
    lines.push(...plan.sequence)
    lines.push('')
    lines.push(formatPlan(plan.rollback))
    return lines.join('\n')
  }
  lines.push(`${plan.kind.toUpperCase()} PLAN (dry-run unless --execute --confirm) prefix=${plan.prefix}`)
  for (const step of plan.steps) {
    lines.push(`# ${step.label}`)
    lines.push(formatStep(step))
  }
  if (plan.verify?.length) {
    lines.push('# verify')
    for (const line of plan.verify) lines.push(`#   ${line}`)
  }
  if (plan.caveats?.length) {
    lines.push('# caveats')
    for (const line of plan.caveats) lines.push(`#   ${line}`)
  }
  return lines.join('\n')
}

export const parseRollbackArgs = (argv) => {
  const [command, ...rest] = argv
  const args = { command }
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]
    if (token === '--execute') {
      args.execute = true
    } else if (token.startsWith('--')) {
      const key = token.slice(2)
      const value = rest[i + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`flag --${key} needs a value`)
      }
      args[key] = value
      i += 1
    } else {
      throw new Error(`unexpected argument "${token}"`)
    }
  }
  return args
}

const runPlan = (plan) => {
  for (const step of plan.steps) {
    console.log(`+ ${formatStep(step)}`)
    const result = spawnSync(step.command[0], step.command.slice(1), {
      stdio: 'inherit',
      env: { ...process.env, ...(step.env || {}) },
    })
    if (result.status !== 0) {
      console.error(`FAILED (${result.status}): ${step.label}`)
      return result.status || 1
    }
  }
  return 0
}

const main = () => {
  let args
  try {
    args = parseRollbackArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    console.error('usage: rollback.mjs <plan|retain|prune-plan|drill> [--prefix ga-<slug>] [--to <head>] [--from <head>] [--tag <head>] [--keep <cur>,<prev>] [--compose-file docker-compose.prod.yml] [--execute --confirm <target>@<prefix>]')
    return 2
  }
  const prefix = args.prefix || DEFAULT_IMAGE_PREFIX
  const composeFile = args['compose-file'] || 'docker-compose.prod.yml'
  try {
    if (args.command === 'plan') {
      const plan = buildRollbackPlan({ prefix, to: args.to, composeFile })
      console.log(formatPlan(plan))
      if (!args.execute) return 0
      if (args.confirm !== `${plan.to}@${plan.prefix}`) {
        console.error(`refusing to execute: pass --confirm ${plan.to}@${plan.prefix} exactly`)
        return 2
      }
      return runPlan(plan)
    }
    if (args.command === 'retain') {
      const plan = buildRetainPlan({ prefix, tag: args.tag })
      console.log(formatPlan(plan))
      if (!args.execute) return 0
      if (args.confirm !== `${plan.tag}@${plan.prefix}`) {
        console.error(`refusing to execute: pass --confirm ${plan.tag}@${plan.prefix} exactly`)
        return 2
      }
      return runPlan(plan)
    }
    if (args.command === 'prune-plan') {
      const keep = String(args.keep || '').split(',').map((s) => s.trim()).filter(Boolean)
      if (!keep.length) {
        console.error('prune-plan needs --keep <currentHead>,<previousHead>')
        return 2
      }
      // Listing existing tags is read-only; removal never runs here.
      const listed = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { encoding: 'utf8' })
      const existingTags = listed.status === 0 ? listed.stdout.split(/\r?\n/) : []
      const plan = buildPrunePlan({ prefix, keep, existingTags })
      console.log(formatPlan(plan))
      if (args.execute) {
        console.error('prune-plan never executes: delete by hand after the soak (docs/rollback-runbook.md)')
        return 2
      }
      return 0
    }
    if (args.command === 'drill') {
      const plan = buildDrillPlan({ prefix, from: args.from, to: args.to, composeFile })
      console.log(formatPlan(plan))
      if (args.execute) {
        console.error('drill is dry-run only here: execute the rollback plan step on a seeded stack (docs/rollback-runbook.md)')
        return 2
      }
      return 0
    }
    console.error(`unknown command "${args.command || ''}" (plan|retain|prune-plan|drill)`)
    return 2
  } catch (error) {
    console.error(error.message)
    return 2
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main())
}
