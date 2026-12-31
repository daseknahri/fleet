import mongoose, { ConnectOptions, Model } from 'mongoose'
import * as env from '../config/env.config'
import * as logger from './logger'
import Booking, { BOOKING_EXPIRE_AT_INDEX_NAME } from '../models/Booking'
import Car from '../models/Car'
import Location from '../models/Location'
import LocationValue from '../models/LocationValue'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'
import PushToken from '../models/PushToken'
import Token, { TOKEN_EXPIRE_AT_INDEX_NAME } from '../models/Token'
import RevokedSession from '../models/RevokedSession'
import UserSession from '../models/UserSession'
import User, { USER_EXPIRE_AT_INDEX_NAME } from '../models/User'
import Country from '../models/Country'
import ParkingSpot from '../models/ParkingSpot'
import AdditionalDriver from '../models/AdditionalDriver'
import AgencyMembership from '../models/AgencyMembership'
import BankDetails from '../models/BankDetails'
import DateBasedPrice from '../models/DateBasedPrice'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import RentalPayment from '../models/RentalPayment'
import CashSession from '../models/CashSession'
import CashMovement from '../models/CashMovement'
import Invoice from '../models/Invoice'
import Approval from '../models/Approval'
import Counter from '../models/Counter'
import ContractInspection from '../models/ContractInspection'
import ContractCharge from '../models/ContractCharge'
import ContractSnapshot from '../models/ContractSnapshot'
import Reminder from '../models/Reminder'
import ReminderFiring from '../models/ReminderFiring'
import ProcessedWebhookEvent from '../models/ProcessedWebhookEvent'
import ReportView from '../models/ReportView'
import NotificationDelivery from '../models/NotificationDelivery'
import MaintenanceExpensePayment from '../models/MaintenanceExpensePayment'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import Quote from '../models/Quote'
import MaintenanceCategory from '../models/MaintenanceCategory'
import RecurringObligation from '../models/RecurringObligation'
import ApiKey from '../models/ApiKey'
import WebhookEndpoint from '../models/WebhookEndpoint'
import WebhookDelivery from '../models/WebhookDelivery'
import * as databaseTTLHelper from './databaseTTLHelper'
import * as databaseLangHelper from './databaseLangHelper'
import * as settingController from '../controllers/settingController'

/**
 * Tracks the current database connection status to prevent redundant connections.
 * Set to true after a successful connection is established via `connect()`,
 * and reset to false after `close()` is called.
 * 
 * @type {boolean}
 */
let isConnected = false

/**
 * Connects to database.
 *
 * @async
 * @param {string} uri 
 * @param {boolean} ssl 
 * @param {boolean} debug 
 * @returns {Promise<boolean>} 
 */
export const connect = async (uri: string, ssl: boolean, debug: boolean): Promise<boolean> => {
  if (isConnected) {
    return true
  }

  const options: ConnectOptions = ssl
    ? {
      tls: true,
      tlsCertificateKeyFile: env.DB_SSL_CERT,
      tlsCAFile: env.DB_SSL_CA,
    }
    : {}

  mongoose.set('debug', debug)
  mongoose.set('autoIndex', process.env.NODE_ENV !== 'production')
  mongoose.Promise = globalThis.Promise

  try {
    await mongoose.connect(uri, options)
    await mongoose.connection.asPromise() // Explicitly wait for connection to be open
    logger.info('Database connected')
    isConnected = true
    return true
  } catch (err) {
    logger.error(' Database connection failed:', err instanceof Error ? err.message : err)
    return false
  }
}

/**
 * Closes database connection.
 *
 * @async
 * @param {boolean} [force=false] 
 * @returns {Promise<void>} 
 */
export const close = async (force = false): Promise<void> => {
  await mongoose.connection.close(force)
  isConnected = false
  logger.info('Database connection closed')
}

/**
 * Pings the database with a real round-trip (GA-Q4-5, GET /health).
 * Returns false — never throws — when not connected, when the ping
 * fails, or when it does not answer within 3 seconds, so a hung
 * database cannot hang the health probe.
 *
 * @async
 * @returns {Promise<boolean>} true when the database answers the ping
 */
export const ping = async (): Promise<boolean> => {
  try {
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
      return false
    }
    const db = mongoose.connection.db
    if (!db) {
      return false
    }
    const pong = await Promise.race([
      db.admin().ping(),
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), 3000)
      }),
    ])
    return pong !== null && pong.ok === 1
  } catch (err) {
    logger.error('Database ping failed:', err instanceof Error ? err.message : err)
    return false
  }
}

/**
 * Creates a text index on a model's field.
 *
 * @param {Model<T>} model - The Mongoose model.
 * @param {string} field - The field to index.
 * @param {string} indexName - The desired index name.
 */
export const createTextIndex = async <T>(model: Model<T>, field: string, indexName: string) => {
  const collection = model.collection
  const fallbackOptions = {
    name: indexName,
    default_language: 'none', // This disables stemming
    language_override: '_none', // Prevent MongoDB from expecting a language field
    background: true,
    weights: { [field]: 1 },
  }

  try {
    // Drop the existing text index if it exists
    const indexes = await collection.indexes()
    const existingIndex = indexes.find((index) => index.name === indexName)
    if (existingIndex) {
      const sameOptions =
        existingIndex.default_language === fallbackOptions.default_language &&
        existingIndex.language_override === fallbackOptions.language_override
      if (!sameOptions) {
        await collection.dropIndex(indexName)
        logger.info(`Dropped old text index "${indexName}" due to option mismatch`)
      } else {
        logger.info(`Text index "${indexName}" already exists and is up to date`)
        return
      }
    }

    // Create new text index with fallback options
    await collection.createIndex({ [field]: 'text' }, fallbackOptions)
    logger.info(`Created text index "${indexName}" on "${field}" with fallback options`)
  } catch (err) {
    logger.error('Failed to create text index:', err)
  }
}

/**
 * R13-§35 — the partial filter the model's schema declares for the named
 * index, if any. The schema is the source of truth: Booking.expireAt
 * carries the R9-40 filter (Booking.ts:472), the User/Token TTL indexes
 * carry none. Mock models in unit tests have no schema — that reads as
 * "no filter", the same as the User/Token case.
 */
const desiredPartialFilter = <T>(model: Model<T>, name: string): Record<string, unknown> | undefined => {
  try {
    const declared = (model as unknown as { schema?: { indexes?: () => [Record<string, unknown>, Record<string, unknown>][] } }).schema?.indexes?.() ?? []
    for (const [, options] of declared) {
      if (options?.name === name && options?.partialFilterExpression && typeof options.partialFilterExpression === 'object') {
        return options.partialFilterExpression as Record<string, unknown>
      }
    }
  } catch {
    // A model shape we cannot read declares no filter.
  }
  return undefined
}

/** Deep-equality for small index-option objects, independent of key order. */
const canonicalFilter = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalFilter(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalFilter(item)}`).join(',')}}`
}

/**
 * R13-DATA-06 - replace the pre-fix global unique email index with the
 * partial one the User schema now declares. The schema edit alone
 * cannot do this: createIndexes() refuses to build `email_1` while a
 * live index with that name but different options exists
 * (IndexOptionsConflict), so the old index would stay and the fix
 * would be a no-op. This runs at the start of initialize(), before
 * createCollection() runs createIndexes() - and before the server
 * listens (index.ts), so no traffic can insert while the index is
 * briefly absent. A fresh database (no User collection yet) is a
 * no-op: createCollection() below creates the collection and builds
 * the partial index from the schema. Idempotent: an already-partial
 * index is left alone.
 */
export const prepareUserEmailIndex = async (): Promise<void> => {
  const indexName = 'email_1'
  const desiredFilter = { deletedAt: null, email: { $type: 'string' } }
  let indexes: Awaited<ReturnType<typeof User.collection.indexes>>
  try {
    indexes = await User.collection.indexes()
  } catch (err: unknown) {
    // NamespaceNotFound (code 26): the collection does not exist yet.
    const code = (err as { code?: number, codeName?: string }).code
    const codeName = (err as { code?: number, codeName?: string }).codeName
    if (code === 26 || codeName === 'NamespaceNotFound') {
      logger.info('User collection does not exist yet - skipping email index preparation')
      return
    }
    throw err
  }
  const existing = indexes.find((index) => index.name === indexName
    || (JSON.stringify(index.key) === JSON.stringify({ email: 1 }) && (index as { unique?: boolean }).unique === true))
  if (!existing || !existing.name) {
    return
  }
  const filter = (existing as { partialFilterExpression?: unknown }).partialFilterExpression
  if (existing.unique === true && canonicalFilter(filter) === canonicalFilter(desiredFilter)) {
    logger.info(`User email index "${indexName}" is already the partial index (deletedAt: null, string emails only)`)
    return
  }
  await User.collection.dropIndex(existing.name)
  logger.info(`Dropped legacy User email index "${existing.name}"; the partial index (deletedAt: null, string emails only) is recreated by createIndexes()`)
}

/**
 * Updates TTL index.
 *
 * @async
 * @param {Model<T>} model
 * @param {string} name
 * @param {number} seconds
 * @returns {Promise<void>}
 */
export const checkAndUpdateTTL = async <T>(
  model: Model<T>,
  name: string,
  seconds: number
) => {
  const indexTag = `${model.modelName}.${name}`
  const indexes = await model.collection.indexes()

  const existing = indexes.find((index) => index.name === name)
  // R13-§35 — the desired filter comes from the schema. A live index
  // whose filter differs from the schema's (in either direction: a plain
  // index where the schema wants the R9-40 filter, or a filtered index
  // where the schema wants none) must be dropped + recreated, or the
  // next schema createIndexes() throws a name conflict (F4 #15 flake).
  const desiredFilter = desiredPartialFilter(model, name)
  const filterDiffers = canonicalFilter((existing as { partialFilterExpression?: unknown } | undefined)?.partialFilterExpression) !== canonicalFilter(desiredFilter)

  // 1. Index does not exist → create it (with the schema filter, if any)
  if (!existing) {
    logger.info(`Creating TTL index "${indexTag}" (${seconds}s)`)
    await databaseTTLHelper.createTTLIndex(model, name, seconds, desiredFilter)
    return
  }

  // 2. TTL or filter differs → drop + recreate
  if (existing.expireAfterSeconds !== seconds || filterDiffers) {
    logger.info(
      `Updating TTL index "${indexTag}" from ${existing.expireAfterSeconds} to ${seconds}${filterDiffers ? ' (partial filter differs from the schema)' : ''}`
    )

    try {
      await model.collection.dropIndex(name)
    } catch (err: any) {
      if (err.codeName !== 'IndexNotFound') {
        logger.error(`Failed to drop TTL index "${indexTag}":`, err)
        throw err
      }
    }

    await databaseTTLHelper.createTTLIndex(model, name, seconds, desiredFilter)
    return
  }

  // 3. Already correct
  logger.info(`TTL index "${indexTag}" is already up to date`)
}

/**
 * Creates a Model.
 *
 * @async
 * @template T 
 * @param {Model<T>} model 
 * @param {boolean} createIndexes
 * @returns {Promise<void>} 
 */
export const createCollection = async <T>(model: Model<T>, createIndexes: boolean = true): Promise<void> => {
  const modelName = model.modelName
  const collections = await model.db.listCollections()
  const exists = collections.some((col) => col.name === modelName)
  if (!exists) {
    await model.createCollection()
    logger.info(`Created collection: ${modelName}`) // Optionally log success
  }

  if (createIndexes) {
    try {
      await model.createIndexes()
      logger.info(`Indexes created for collection: ${modelName}`)
    } catch (err) {
      // R9-02 — a failed index build (e.g. a unique build against
      // pre-existing duplicates) used to reject the whole initialize()
      // and exit the process. Log loudly and continue: the boot-time
      // unique-index audit below reports the miss, and the process
      // stays up to serve while it is fixed.
      logger.error(`Failed to create indexes for collection: ${modelName}:`, err instanceof Error ? err.message : err)
    }
  }
}

/**
 * Helper utility to infer the union type of array elements.
 *
 * @template {readonly unknown[]} T 
 * @param {T} models 
 * @returns {T} 
 */
const defineModels = <T extends readonly unknown[]>(models: T) => models

/**
 * Array of Mongoose model constructors used throughout the application.
 * Each element corresponds to a Mongoose model imported from the respective model files.
 *
 * The array is a readonly tuple preserving the exact model constructor types.
 * 
 */
export const models = defineModels([
  AdditionalDriver,
  AgencyMembership,
  BankDetails,
  Booking,
  Car,
  Country,
  DateBasedPrice,
  Location,
  LocationValue,
  MaintenanceExpense,
  MaintenanceWorkOrder,
  MaintenanceSchedule,
  RentalPayment,
  CashSession,
  CashMovement,
  Invoice,
  Approval,
  Counter,
  Notification,
  NotificationCounter,
  ParkingSpot,
  PushToken,
  Token,
  RevokedSession,
  // R34 (gap-hunt #5): registered so initialize() builds the
  // unique sid + TTL expireAt indexes at boot (same load-bearing
  // reason as RevokedSession - autoIndex does not run here).
  UserSession,
  User,
  ContractInspection,
  ContractCharge,
  ContractSnapshot,
  // GA-PAR-13: registered so initialize() calls createIndexes() for
  // them at boot — load-bearing for ReminderFiring's UNIQUE claim
  // index (reminder, occurrenceAt, offsetHours), the reminders
  // engine's exactly-once mechanism. (Mongoose autoIndex does not run
  // in this runtime; unregistered models get no indexes at all.)
  Reminder,
  ReminderFiring,
  // R13-ROB-09 - registered so initialize() builds its UNIQUE eventId
  // index at boot (same load-bearing reason as ReminderFiring).
  ProcessedWebhookEvent,
  // GA-PAR-14: registered so initialize() creates its indexes at boot.
  ReportView,
  // R9-02 (round 9): NotificationDelivery was never registered, so its
  // UNIQUE dedupe claim index was never built in production and every
  // auto reminder re-fired on every pass (2,291 rows on 65 duplicated
  // claim keys). R9-14: the same unregistered-model cause left the
  // unique indexes of these four siblings unbuilt in production too.
  NotificationDelivery,
  MaintenanceExpensePayment,
  AgencyReturnSettings,
  Quote,
  MaintenanceCategory,
  // 26 Dec 2026 (recurrent types) - registered so initialize() builds
  // its indexes at boot (supplier/car/kind + category), same reason
  // as MaintenanceCategory above.
  RecurringObligation,
  // R36 (gap-hunt #7): registered so initialize() builds the
  // unique ApiKey prefix index + delivery retry/log indexes at
  // boot (autoIndex does not run in this runtime).
  ApiKey,
  WebhookEndpoint,
  WebhookDelivery,
] as const)

/**
 * R9-02 — boot-time assertion: every UNIQUE index a registered model
 * declares must actually exist live. Returns the missing ones (empty
 * when the boot built everything). A declared unique index that is
 * missing is a silent exactly-once / idempotency failure — the
 * NotificationDelivery dedupe index was missing for exactly this
 * reason — so the caller (initialize) logs each miss loudly. Matching
 * is by declared index name when one exists, otherwise by key shape.
 * Models whose collection does not exist yet are skipped: at boot
 * createCollection() runs first and creates every registered
 * collection, so a live miss is real.
 */
export interface MissingUniqueIndex {
  model: string
  collection: string
  indexName: string
  key: Record<string, unknown>
}

// R15 (FE C1) — last boot audit result, surfaced on /health.
let missingUniqueIndexes: MissingUniqueIndex[] | null = null
export const getMissingUniqueIndexes = (): MissingUniqueIndex[] | null => missingUniqueIndexes
export const setMissingUniqueIndexes = (missing: MissingUniqueIndex[] | null) => {
  missingUniqueIndexes = missing
}

/**
 * R19 (R18 gap-hunt #3) - required NON-unique perf indexes. Boot
 * createCollection() already calls model.createIndexes() for every
 * registered model, but a per-model build failure is swallowed
 * (logged, boot continues) and the audit below only checked UNIQUE
 * indexes: the R14 Booking list index could be missing in prod with
 * no signal anywhere - silent perf regression on every list/queue/
 * picker query. These shapes are now ensured explicitly at boot
 * (idempotent createIndex, matched by key shape so an index built
 * by an earlier boot under its default name is recognised, never
 * renamed into an IndexOptionsConflict) and audited into /health
 * by friendly name, so omission is loud, not silent.
 */
export interface RequiredPerfIndex {
  model: string
  /** Friendly label reported on /health. */
  label: string
  key: Record<string, 1 | -1>
  name?: string
}

export const REQUIRED_PERF_INDEXES: RequiredPerfIndex[] = [
  {
    model: 'Booking',
    label: 'booking_supplier_status_deleted_created',
    key: { supplier: 1, status: 1, deletedAt: 1, createdAt: -1, _id: 1 },
  },
  {
    model: 'Booking',
    label: 'booking_supplier_payment_due',
    key: { supplier: 1, paymentDueBy: 1 },
    name: 'booking_supplier_payment_due',
  },
  // No name: driver_1 already exists from the field-level index;
  // a named same-key createIndex conflicts (R19 smoke). Key-shape
  // matching recognises it; the label is only the /health name.
  { model: 'Booking', label: 'booking_driver', key: { driver: 1 } },
  { model: 'Booking', label: 'booking_car', key: { car: 1 }, name: 'booking_car' },
]

let missingPerfIndexes: MissingUniqueIndex[] | null = null
export const getMissingPerfIndexes = (): MissingUniqueIndex[] | null => missingPerfIndexes
export const setMissingPerfIndexes = (missing: MissingUniqueIndex[] | null) => {
  missingPerfIndexes = missing
}

const modelByName = (name: string): Model<unknown> | undefined => (
  models.find((m) => (m as Model<unknown>).modelName === name) as Model<unknown> | undefined
)

/** Idempotent: createIndex on an existing same-key index is a no-op. */
export const ensureRequiredIndexes = async (): Promise<void> => {
  for (const required of REQUIRED_PERF_INDEXES) {
    const model = modelByName(required.model)
    if (!model) {
      logger.error(`[databaseHelper.ensureRequiredIndexes] Unknown model ${required.model} for ${required.label}`)
      continue
    }
    try {
      // No name for the R14 shape: an earlier boot may already hold
      // it under the default name; naming it now would conflict.
      await model.collection.createIndex(
        required.key,
        required.name ? { name: required.name, background: true } : { background: true },
      )
    } catch (err) {
      logger.error(`[databaseHelper.ensureRequiredIndexes] Failed to ensure ${required.model}.${required.label}:`, err instanceof Error ? err.message : err)
    }
  }
}

export const auditPerfIndexes = async (): Promise<MissingUniqueIndex[]> => {
  const missing: MissingUniqueIndex[] = []
  for (const required of REQUIRED_PERF_INDEXES) {
    const model = modelByName(required.model)
    if (!model) {
      continue
    }
    try {
      const collections = await model.db.listCollections()
      if (!collections.some((c) => c.name === model.collection.name)) {
        continue
      }
      const live = await model.collection.indexes()
      const found = live.some((idx) => JSON.stringify(idx.key) === JSON.stringify(required.key))
      if (!found) {
        missing.push({
          model: required.model,
          collection: model.collection.name,
          indexName: required.label,
          key: required.key,
        })
      }
    } catch (err) {
      logger.error(`[databaseHelper.auditPerfIndexes] Could not audit ${required.model}.${required.label}:`, err instanceof Error ? err.message : err)
    }
  }
  return missing
}

export const auditUniqueIndexes = async (): Promise<MissingUniqueIndex[]> => {
  const missing: MissingUniqueIndex[] = []
  for (const model of models) {
    const typed = model as Model<unknown>
    try {
      // Mongoose's listCollections() takes no filter argument; filter
      // client-side on the returned collection names.
      const collections = await typed.db.listCollections()
      const exists = collections.some((c) => c.name === typed.collection.name)
      if (!exists) {
        continue
      }
      const live = await typed.collection.indexes()
      const declared = typed.schema.indexes()
      for (const [key, options] of declared) {
        if (!options || (options as { unique?: boolean }).unique !== true) {
          continue
        }
        const name = (options as { name?: string }).name
        const found = live.some((idx) => (name
          ? idx.name === name
          : JSON.stringify(idx.key) === JSON.stringify(key)))
        if (!found) {
          missing.push({
            model: typed.modelName,
            collection: typed.collection.name,
            indexName: name || JSON.stringify(key),
            key: key as Record<string, unknown>,
          })
        }
      }
    } catch (err) {
      logger.error(`[databaseHelper.auditUniqueIndexes] Could not audit indexes for ${typed.modelName}:`, err instanceof Error ? err.message : err)
    }
  }
  return missing
}

/**
 * Initializes database.
 *
 * @async
 * @param {boolean} createIndexes
 * @returns {Promise<boolean>} 
 */
const prepareApprovalIndexes = async () => {
  const indexes = await Approval.collection.indexes()
  const legacy = indexes.find((index) => index.name === 'supplier_1_subject_1_subjectType_1' && index.unique)
  if (legacy) {
    if (legacy.name) {
      await Approval.collection.dropIndex(legacy.name)
    }
    logger.info('Dropped legacy global approval subject index; scoped pending index will be recreated')
  }
}
export const initialize = async (createIndexes: boolean = true): Promise<boolean> => {
  try {
    //
    // Check if connection is ready
    //
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
      throw new Error('Mongoose connection is not ready')
    }

    //
    // R13-DATA-06 - drop the legacy global unique email index (if any)
    // BEFORE createCollection() runs createIndexes(): the schema's new
    // partial index carries the same name, and createIndexes() would
    // otherwise throw an IndexOptionsConflict and leave the old index
    // in place. Runs before the server listens (index.ts), so no
    // traffic can insert while the index is briefly absent.
    //
    await prepareUserEmailIndex()

    //
    // Create collections
    //
    await Promise.all(models.map((model) => createCollection(model as Model<unknown>, createIndexes)))

    //
    // Feature detection and conditional text index creation (backward compatible with older versions)
    //
    await createTextIndex(LocationValue, 'value', 'value_text')
    await createTextIndex(Car, 'name', 'name_text')

    //
    // Update TTL index if configuration changes
    //
    await Promise.all([
      checkAndUpdateTTL(Booking, BOOKING_EXPIRE_AT_INDEX_NAME, env.BOOKING_EXPIRE_AT),
      checkAndUpdateTTL(User, USER_EXPIRE_AT_INDEX_NAME, env.USER_EXPIRE_AT),
      checkAndUpdateTTL(Token, TOKEN_EXPIRE_AT_INDEX_NAME, env.TOKEN_EXPIRE_AT),
    ])

    //
    // R9-02 — boot-time assertion: every declared unique index must
    // exist live. A miss is logged loudly (and never throws boot):
    // the dedupe / idempotency indexes are load-bearing, and a miss
    // here is the earliest possible signal.
    //
    // R19: ensure the required perf indexes explicitly (idempotent)
    // before auditing, so a swallowed createIndexes() failure above
    // is retried shape-by-shape and any remaining miss is reported.
    if (createIndexes) {
      await ensureRequiredIndexes()
    }
    try {
      const missingUnique = await auditUniqueIndexes()
      setMissingUniqueIndexes(missingUnique)
      for (const miss of missingUnique) {
        logger.error(`[databaseHelper] MISSING UNIQUE INDEX: model ${miss.model} collection ${miss.collection} index ${miss.indexName} — declared unique index does not exist in the database`)
      }
    } catch (auditErr) {
      setMissingUniqueIndexes(null)
      logger.error('[databaseHelper] Unique-index audit failed:', auditErr instanceof Error ? auditErr.message : auditErr)
    }
    try {
      const missingPerf = await auditPerfIndexes()
      setMissingPerfIndexes(missingPerf)
      for (const miss of missingPerf) {
        logger.error(`[databaseHelper] MISSING PERF INDEX: model ${miss.model} collection ${miss.collection} index ${miss.indexName} - required perf index does not exist in the database`)
      }
    } catch (auditErr) {
      setMissingPerfIndexes(null)
      logger.error('[databaseHelper] Perf-index audit failed:', auditErr instanceof Error ? auditErr.message : auditErr)
    }

    //
    // Initialize collections
    //
    const results = await Promise.all([
      databaseLangHelper.initializeLocations(),
      databaseLangHelper.initializeCountries(),
      databaseLangHelper.initializeParkingSpots(),
      settingController.init(),
    ])

    const res = results.every(Boolean)

    if (res) {
      logger.info('Database initialized successfully')
    } else {
      logger.error('Some parts of the database failed to initialize')
    }

    return res
  } catch (err) {
    logger.error(' Database initialization error:', err)
    await close()
    return false
  }
}
