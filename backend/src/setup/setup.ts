import 'dotenv/config'
import fs from 'node:fs'
import asyncFs from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'
import url from 'node:url'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as databaseHelper from '../utils/databaseHelper'
import * as helper from '../utils/helper'
import User from '../models/User'
import * as logger from '../utils/logger'
import * as authHelper from '../utils/authHelper'
import {
  DEFAULT_AVATAR_FILENAMES,
  generateAvatarImageDerivatives,
  imageDerivativeFilename,
  AVATAR_IMAGE_DERIVATIVE_WIDTHS,
} from '../utils/carImageDerivatives'

const DEFAULT_USER_AVATARS = [...DEFAULT_AVATAR_FILENAMES]

const resolveSeedImage = (filename: string): string | null => {
  const currentDir = path.dirname(url.fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(currentDir, '../../scripts/img', filename),
    path.resolve(currentDir, '../../../scripts/img', filename),
    path.resolve(process.cwd(), 'scripts/img', filename),
    path.resolve(process.cwd(), 'backend/scripts/img', filename),
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

//
// The CDN users directory is a Docker volume and starts empty, so the default supplier.png,
// customer.png and avatar.jpg images referenced by seeded accounts would otherwise return 404
// and be blocked by browsers. Install the shared defaults once, without overwriting uploads.
// R34 (gap-hunt #1): like uploaded avatars, the default originals live in the PRIVATE
// users store and only bounded WebP derivatives are public. A legacy public original
// (pre-R34 volume) is privatized the same way the backfill script does it: derivatives
// first, then the original moves private (never overwriting a private original).
//
const ensureDefaultUserAvatars = async () => {
  await helper.mkdir(env.CDN_USERS)
  await helper.mkdir(env.CDN_USERS_PRIVATE)
  for (const filename of DEFAULT_USER_AVATARS) {
    const derivative = path.join(
      env.CDN_USERS,
      imageDerivativeFilename(filename, AVATAR_IMAGE_DERIVATIVE_WIDTHS[1]),
    )
    const privateTarget = path.join(env.CDN_USERS_PRIVATE, filename)
    const legacyPublic = path.join(env.CDN_USERS, filename)
    if (await helper.pathExists(derivative)) {
      continue
    }
    const source = (await helper.pathExists(privateTarget))
      ? privateTarget
      : (await helper.pathExists(legacyPublic))
        ? legacyPublic
        : resolveSeedImage(filename)
    if (!source) {
      logger.warn(`Default user avatar ${filename} source not found.`)
      continue
    }
    if (source !== privateTarget && !(await helper.pathExists(privateTarget))) {
      await asyncFs.copyFile(source, privateTarget)
    }
    await generateAvatarImageDerivatives(privateTarget, env.CDN_USERS, filename)
    if (await helper.pathExists(legacyPublic)) {
      await asyncFs.unlink(legacyPublic)
    }
    logger.info(`Installed default user avatar: ${filename}`)
  }
}

try {
  await ensureDefaultUserAvatars()

  const connected = await databaseHelper.connect(env.DB_URI, env.DB_SSL, env.DB_DEBUG)

  if (!connected) {
    logger.error('Failed to connect to the database')
    process.exit(1)
  }

  // create admin user if it doesn't exist
  const adminUser = await User.findOne({ email: env.ADMIN_EMAIL })

  // Wave D (B13) — setup runs every boot: if BC_ADMIN_EMAIL changed,
  // seeding a second admin would leave the old one active forever
  // (two platform admins, one forgotten). When any admin already
  // exists under a different email, refuse to seed another and say
  // so loudly; rotating the admin email is a deliberate manual act
  // (update the existing admin's email, or delete it first).
  const existingAdmin = adminUser ? null : await User.findOne({ type: bookcarsTypes.UserType.Admin })

  if (!adminUser && existingAdmin) {
    logger.warn('Admin user already exists under a different email - not seeding a second admin. Update the existing admin email manually if BC_ADMIN_EMAIL was changed on purpose.')
  } else if (!adminUser) {
    // R13-INF-02 — the seeded admin gets a random one-time password,
    // never a public default. It is printed to stdout once here (see
    // NEW-P2-06 below) and the account is flagged mustChangePassword,
    // so sign-in refuses it until the password has been changed
    // (userController.signin).
    const password = crypto.randomBytes(16).toString('hex')
    const passwordHash = await authHelper.hashPassword(password)

    const newAdmin = new User({
      fullName: 'admin',
      email: env.ADMIN_EMAIL,
      password: passwordHash,
      language: env.DEFAULT_LANGUAGE,
      type: bookcarsTypes.UserType.Admin,
      active: true,
      verified: true,
    })
    newAdmin.set('mustChangePassword', true)
    await newAdmin.save()
    // NEW-P2-06 — the one-time password goes to STDOUT ONLY, never
    // through logger.info: the logger also writes logs/all.log, which
    // is rotated but never purged and is now included in the backup
    // store. Stdout reaches only the process output (terminal /
    // container log stream) and no persisted file. The account cannot
    // sign in until the password is changed (mustChangePassword), so
    // the value is useless after first use.
    process.stdout.write(`Admin user created successfully - one-time password: ${password} (change it at first sign-in)\n`)
    logger.info('Admin user created successfully (one-time password printed to stdout only)')
  } else {
    logger.info('Admin user already exists')
  }
  process.exit(0)
} catch (err) {
  logger.error('Error during setup:', err)
  process.exit(1)
}
