import 'dotenv/config'
// globalSetup is loaded by Jest as a compiled Node module, outside the test transform.
import * as env from '../src/config/env.config.js'
import * as logger from '../src/utils/logger.js'
import mongoose from 'mongoose'
import * as databaseHelper from '../src/utils/databaseHelper.js'
import User from '../src/models/User.js'
import NotificationDelivery from '../src/models/NotificationDelivery.js'
import CashMovement from '../src/models/CashMovement.js'
import Rating from '../src/models/Rating.js'
import CashSession from '../src/models/CashSession.js'
import * as authHelper from '../src/utils/authHelper.js'

export default async function globalSetup() {
  try {
    //
    // create admin from env if not found
    //
    if (env.ADMIN_EMAIL) {
      await databaseHelper.connect(env.DB_URI, false, false)
      // F8 / D-QA-1 — test isolation: the Admin aggregate assertions
      // (dashboardF8) are exact only on a clean test DB, and every suite
      // cleans only its own fixtures by exact ID in afterAll, so residue
      // from earlier runs polluted the aggregates (contractAmount
      // 1500 -> 3745, overdue 1000 -> 10599, fleet total 4 -> 15).
      // Drop the test database once per Jest run, before the admin user
      // is (re)created. Refused under NODE_ENV=production so a test run
      // can never wipe a live database; a drop failure is logged and the
      // run continues (admin creation must not be skipped because of it).
      // R18 — never drop a database whose name does not look like a
      // test database, whatever NODE_ENV says.
      if (process.env.NODE_ENV === 'production') {
        logger.error('globalSetup: refusing to drop the database under NODE_ENV=production')
      } else if (!/test|jest/i.test(mongoose.connection.name || '')) {
        logger.error(`globalSetup: refusing to drop database "${mongoose.connection.name}" — name must match /test|jest/i`)
        await databaseHelper.close()
        return
      } else {
        try {
          await mongoose.connection.dropDatabase()
          logger.info(`globalSetup: dropped test database ${mongoose.connection.name}`)
        } catch (dropErr) {
          logger.error('globalSetup: failed to drop the test database, continuing with existing data', dropErr)
        }
      }
      // Wave 2 fix — Mongoose builds indexes asynchronously in the
      // background; tests that rely on a duplicate-key error flake when
      // they run before the index exists (User unique email: duplicate
      // signup / duplicate email; NotificationDelivery dedupe index: F8
      // reminder dedupe / weekly recap). The database was just dropped,
      // so build both now and await them — every suite then starts with
      // the indexes in place.
      await User.ensureIndexes()
      await NotificationDelivery.ensureIndexes()
      // R8 gate-fix — same Wave 2 flake class: the R3-12 concurrent
      // double-link tests (gh33Relink, gh24ExpenseLink) rely on the sparse
      // unique index on CashMovement.idempotencyKey for the loser's E11000.
      // The database was just dropped, so build it now and await it —
      // otherwise the index only appears when some suite boots the server,
      // at a suite-order-dependent time, and R3-12 flakes.
      await CashMovement.ensureIndexes()
      // Integration 20270101 - same Wave 2 flake class, found running
      // all six 1 Jan slice suites together on a fresh DB: the
      // publicReviews one-review-per-booking test inserted a duplicate
      // Rating before the unique booking index finished building, and
      // the extra row then broke four later count assertions in that
      // suite. CashSession carries the #9 slice 3 per-branch open
      // session unique index - same duplicate-key reliance. Build
      // both now, on the just-dropped database, and await them.
      await Rating.ensureIndexes()
      await CashSession.ensureIndexes()
      const adminFromEnv = await User.findOne({ email: env.ADMIN_EMAIL })
      if (!adminFromEnv) {
        const passwordHash = await authHelper.hashPassword('Un1tTest5')
        const admin = new User({
          fullName: 'admin',
          email: env.ADMIN_EMAIL,
          language: 'en',
          password: passwordHash,
          type: 'admin',
          active: true,
          verified: true,
        })
        await admin.save()
        logger.info('globalSetup: Admin user created:', admin._id.toString())
      }
      await databaseHelper.close()
    }
  } catch (err) {
    logger.error('Error while running global setup', err)
  }
}
