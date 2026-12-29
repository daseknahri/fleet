import 'dotenv/config'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import User from '../src/models/User'

// R13-DATA-06 — the User email unique index is partial on live rows
// only (deletedAt: null): a trashed client's email is reusable, a
// live email still collides, and the boot-time repair replaces a
// legacy global unique index with the partial one. Model-level only —
// no app import, no provider mocks. Run singly: the repair test drops
// and rebuilds the live email index, which would race any other suite
// sharing the database.
const rand = () => Math.random().toString(36).slice(2, 10)
const makeEmail = () => `r13c-email-${rand()}@test.bookcars.ma`

const makeUser = (email: string) => User.create({
  email,
  fullName: 'R13C Email Index',
  language: 'en',
  type: bookcarsTypes.UserType.User,
  active: true,
  verified: true,
})

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  await User.ensureIndexes()
})

afterAll(async () => {
  await databaseHelper.close()
})

describe('R13-DATA-06 user email index', () => {
  it('replaces a legacy global unique index with the partial one at boot', async () => {
    // Simulate a pre-fix production database: drop the partial index
    // and build the old global unique index under the same name.
    // Retry on IndexOptionsConflict (code 86): with autoIndex on (test
    // env only), Mongoose can recreate the partial index between the
    // drop and the create - one C3 run hit exactly that race. Production
    // has autoIndex off, so the race cannot occur there: the repair runs
    // once at boot, before the server listens.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await User.collection.dropIndex('email_1')
        await User.collection.createIndex({ email: 1 }, { unique: true, name: 'email_1' })
        break
      } catch (err: unknown) {
        if ((err as { code?: number }).code === 86 && attempt < 5) {
          await new Promise((resolve) => setTimeout(resolve, 200))
          continue
        }
        throw err
      }
    }
    const legacy = (await User.collection.indexes()).find((index) => index.name === 'email_1')
    expect(legacy?.unique).toBe(true)
    expect(legacy?.partialFilterExpression).toBeUndefined()

    await databaseHelper.prepareUserEmailIndex()
    await User.createIndexes()

    const live = (await User.collection.indexes()).find((index) => index.name === 'email_1')
    expect(live?.unique).toBe(true)
    expect(live?.partialFilterExpression).toEqual({ deletedAt: null, email: { $type: 'string' } })

    // The replaced index behaves: a trashed email is reusable.
    const email = makeEmail()
    const trashed = await makeUser(email)
    await User.updateOne({ _id: trashed._id }, { $set: { deletedAt: new Date() } })
    const again = await makeUser(email)
    expect(again._id).toBeTruthy()
    await User.deleteMany({ _id: { $in: [trashed._id, again._id] } })
  })

  it('declares the partial unique index on live rows', async () => {
    const live = (await User.collection.indexes()).find((index) => index.name === 'email_1')
    expect(live?.unique).toBe(true)
    expect(live?.partialFilterExpression).toEqual({ deletedAt: null, email: { $type: 'string' } })
  })

  it('a trashed email is reusable; a live email still collides (E11000)', async () => {
    const email = makeEmail()
    const first = await makeUser(email)
    await User.updateOne({ _id: first._id }, { $set: { deletedAt: new Date() } })
    const second = await makeUser(email)
    expect(second._id).toBeTruthy()
    let code: unknown
    try {
      await makeUser(email)
    } catch (err: unknown) {
      code = (err as { code?: unknown }).code
    }
    expect(code).toBe(11000)
    await User.deleteMany({ _id: { $in: [first._id, second._id] } })
  })
})
