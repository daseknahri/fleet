/**
 * Resets the E2E admin to the documented dev-seed credentials — run by
 * global-setup right after setup.js (step 6b).
 *
 * Why: R13-INF-02 made setup.js create a missing admin with a RANDOM
 * one-time password + mustChangePassword=true (sign-in refuses it until
 * the password is changed). The E2E suite signs in as admin with the
 * documented dev-seed password (B00kC4r5 — see DEVELOPMENT_SEEDING.md
 * and e2e/setup/auth.setup.ts) and has no way to learn the random
 * password, so the `sign in as admin` setup step failed with
 * "Incorrect email or password" and the whole suite stopped (13 specs
 * did not run). This harness-only reset restores the known test
 * credentials for the E2E database only: it never runs against
 * production and changes no production behavior. It fails hard if the
 * admin is missing, so a silent no-op can never mask a seeding failure.
 *
 * Same import pattern as seed-late-return.mjs: mongoose + compiled
 * models/helpers from backend/dist via explicit relative paths.
 */
import mongoose from '../../backend/node_modules/mongoose/index.js'
import User from '../../backend/dist/src/models/User.js'
import { hashPassword } from '../../backend/dist/src/utils/authHelper.js'

const ADMIN_EMAIL = 'admin@bookcars.ma'
const ADMIN_PASSWORD = 'B00kC4r5'

async function main() {
  const uri = process.env.BC_DB_URI
  if (!uri) {
    throw new Error('reset-e2e-admin: BC_DB_URI is not set')
  }
  await mongoose.connect(uri)

  const admin = await User.findOne({ email: ADMIN_EMAIL })
  if (!admin) {
    throw new Error('reset-e2e-admin: admin user not found — run setup.js first')
  }
  admin.password = await hashPassword(ADMIN_PASSWORD)
  admin.set('mustChangePassword', false)
  await admin.save()
  console.log('[e2e setup] admin reset to the documented dev-seed password (mustChangePassword cleared)')

  await mongoose.disconnect()
}

main().catch((err) => {
  console.error('[e2e setup] reset-e2e-admin failed:', err)
  process.exit(1)
})
