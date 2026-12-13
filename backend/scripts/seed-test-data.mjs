// Gestion Auto LOCAL test-data seed (12 Dec 2026).
// Idempotent: upserts by stable email / plate / booking reference /
// payment idempotencyKey / invoice number. Re-running resets the
// GA-TEST-* bookings to the states below with dates relative to the
// run day (pickup today / return today always work). Local only:
// refuses NODE_ENV=production and non-local DB hosts.
//
// Run inside the backend container (mongoose + bcrypt + BC_DB_URI):
//   docker cp backend/scripts/seed-test-data.mjs bookcars-bc-backend-1:/bookcars/backend/seed-test-data.mjs
//   docker exec bookcars-bc-backend-1 node seed-test-data.mjs
import mongoose from 'mongoose'
import bcrypt from 'bcrypt'

if (process.env.NODE_ENV === 'production') { console.error('REFUSE: production'); process.exit(1) }
const uri = process.env.BC_DB_URI || ''
if (!/@(mongo|localhost|127\.0\.0\.1)[:/]/.test(uri)) { console.error('REFUSE: DB host is not local mongo/localhost'); process.exit(1) }

await mongoose.connect(uri)
const db = mongoose.connection.db
const OID = mongoose.Types.ObjectId
const now = new Date()
const day = (offset, hour = 10) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 0)); d.setUTCDate(d.getUTCDate() + offset); return d }

const users = db.collection('User')
const cars = db.collection('Car')
const bookings = db.collection('Booking')
const payments = db.collection('RentalPayment')
const invoices = db.collection('Invoice')
const locations = db.collection('Location')

const baseUser = {
  language: 'en', enableEmailNotifications: true,
  emailNotificationCategories: { returnsDue: true, carDueDates: true, signedContracts: true, weeklyRecap: true, tips: true, news: true },
  blacklisted: false, isSocial: false, verified: true, active: true,
  mustChangePassword: false, failedSignInAttempts: 0, signupOrigin: 'admin',
  payLater: true, vatEnabled: false, licenseRequired: false,
  consentGiven: true, consentScope: 'all', contracts: [], clientDocuments: [], trashHistory: [],
}

// R18 — passwords come from env (GA_SEED_*_PASSWORD), never committed.
// Re-running without env preserves the existing hash instead of resetting
// a password the tester may have changed; a fresh user without env throws.
async function upsertUser(emails, fields, passwordEnv) {
  const existing = await users.findOne({ email: { $in: emails } })
  const password = process.env[passwordEnv]
  if (!existing && !password) throw new Error(`Set ${passwordEnv} to seed a fresh ${emails[0]}`)
  const hash = password ? await bcrypt.hash(password, 10) : existing.password
  const doc = { ...baseUser, ...fields, password: hash, updatedAt: now }
  if (existing) {
    await users.updateOne({ _id: existing._id }, { $set: doc, $unset: { signInLockedUntil: '', deletedAt: '', deactivatedAt: '' } })
    return existing._id
  }
  const r = await users.insertOne({ ...doc, tokenVersion: 0, createdAt: now, __v: 0 })
  return r.insertedId
}

// --- Accounts (local throwaway passwords, documented in test-data record) ---
const ownerId = await upsertUser(['owner@ga.test', 'dev-seed-supplier@bookcars.ma'], {
  email: 'owner@ga.test', fullName: 'GA Qualification Agency', type: 'supplier',
  phone: '+212612345678', whatsappNumber: '+212612345678',
  bio: 'TEST local agency - replace WhatsApp/RIB with real values before real use',
  avatar: 'supplier.png',
}, 'GA_SEED_OWNER_PASSWORD')
await users.updateOne({ _id: ownerId }, { $unset: { supplier: '' } })

const staffId = await upsertUser(['staff@ga.test'], {
  email: 'staff@ga.test', fullName: 'TEST Counter Agent', type: 'staff', supplier: ownerId, phone: '+212600000002',
}, 'GA_SEED_STAFF_PASSWORD')

const customerId = await upsertUser(['customer@ga.test', 'dev-seed-customer@bookcars.ma'], {
  email: 'customer@ga.test', fullName: 'TEST Customer', type: 'user', supplier: ownerId, phone: '+212600000003', avatar: 'customer.png',
}, 'GA_SEED_CUSTOMER_PASSWORD')

await upsertUser(['admin@fleetrent.local'], {
  email: 'admin@fleetrent.local', fullName: 'TEST Platform Admin', type: 'admin',
}, 'GA_SEED_ADMIN_PASSWORD')

const driverIds = { customer: customerId }
for (const [key, name, email] of [
  ['sara', 'TEST Sara Benali', 'sara@ga.test'],
  ['youssef', 'TEST Youssef El Amrani', 'youssef@ga.test'],
  ['fatima', 'TEST Fatima Zahra', 'fatima@ga.test'],
]) {
  driverIds[key] = await upsertUser([email], { email, fullName: name, type: 'user', supplier: ownerId, phone: '+212600000010' }, 'GA_SEED_CUSTOMER_PASSWORD')
}

await db.collection('AgencyMembership').updateOne(
  { supplier: ownerId, user: staffId },
  { $set: { supplier: ownerId, user: staffId, role: 'counterAgent', status: 'active', invitedBy: ownerId, activatedAt: now, updatedAt: now }, $setOnInsert: { createdAt: now, __v: 0 } },
  { upsert: true },
)

// --- Agency bank details (TEST) + return rates ---
const bank = await db.collection('BankDetails').findOne({ supplier: ownerId })
await db.collection('BankDetails').updateOne(
  { supplier: ownerId },
  { $set: { supplier: ownerId, accountHolder: 'GA Qualification Agency (TEST local)', bankName: 'TEST Bank - replace with real RIB', iban: bank?.iban || 'MA64011519000001205000534921', swiftBic: 'BCMAMAMC', showBankDetailsPage: false, updatedAt: now }, $setOnInsert: { createdAt: now, __v: 0 } },
  { upsert: true },
)
await db.collection('AgencyReturnSettings').updateOne(
  { supplier: ownerId },
  { $set: { supplier: ownerId, fuelPricePerLitre: 15, washFee: 50, lateFeePerHour: 50, lateFeePerDay: 300, oneWayFee: 200, noShowFeeAmount: 300, defaultDeposit: 1500, updatedAt: now }, $unset: { includedKmPerDay: '', extraKmPrice: '' }, $setOnInsert: { createdAt: now, __v: 0 } },
  { upsert: true },
)

// --- Cars (upsert by plate, clone shape from an existing car) ---
const locs = await locations.find({ supplier: ownerId }).toArray()
const locIds = locs.map(l => l._id)
if (!locIds.length) { console.error('No locations for agency - run dev seed first'); process.exit(1) }
const templateCar = await cars.findOne({ supplier: ownerId })
const carSpecs = [
  ['TEST-001', 'TEST - Dacia Logan', 300, 1500, -1, 'mini', 'diesel', 'manual', 5],
  ['TEST-003', 'TEST - Renault Clio', 400, 2000, -1, 'mini', 'gasoline', 'manual', 5],
  ['TEST-009', 'TEST - Volkswagen Golf', 400, 2000, -1, 'mini', 'diesel', 'automatic', 5],
  ['TEST-006', 'TEST - Toyota Corolla', 450, 2500, -1, 'mini', 'hybrid', 'automatic', 5],
  ['TEST-010', 'TEST - Dacia Duster', 500, 2500, 250, 'midi', 'diesel', 'manual', 5],
  ['TEST-011', 'TEST - Hyundai Accent', 350, 1750, -1, 'mini', 'gasoline', 'automatic', 5],
  ['TEST-012', 'TEST - Peugeot 208', 380, 1900, -1, 'mini', 'gasoline', 'manual', 5],
  ['TEST-013', 'TEST - Toyota Land Cruiser', 900, 4500, 200, 'maxi', 'diesel', 'automatic', 7],
]
const carIds = {}
for (const [plate, name, dailyPrice, deposit, mileage, range, type, gearbox, seats] of carSpecs) {
  const fields = { name, supplier: ownerId, locations: locIds, dailyPrice, deposit, mileage, range, type, gearbox, seats, available: true, fullyBooked: false, comingSoon: false, operationalStatus: 'inService', licensePlate: plate, updatedAt: now }
  const existing = await cars.findOne({ licensePlate: plate })
  if (existing) { await cars.updateOne({ _id: existing._id }, { $set: fields }); carIds[plate] = existing._id }
  else {
    const clone = { ...templateCar, ...fields, createdAt: now }
    delete clone._id; delete clone.odometerKm; delete clone.lastKnownLocation; delete clone.lastKnownLocationAt
    const r = await cars.insertOne(clone); carIds[plate] = r.insertedId
  }
}

// --- Open cash session (today) ---
let session = await db.collection('CashSession').findOne({ supplier: ownerId, account: 'cash', status: 'open' })
if (session) {
  // R18 — preserve an existing open session exactly (openingBalance /
  // openedAt / openedBy may be real tester state); only insert if none.
  console.log(`Preserving existing open cash session ${session._id} openingBalance=${session.openingBalance}`)
} else {
  const r = await db.collection('CashSession').insertOne({ supplier: ownerId, account: 'cash', currency: 'MAD', openedAt: day(0, 8), openedBy: ownerId, openingBalance: 500, status: 'open', createdAt: now, updatedAt: now, __v: 0 })
  session = { _id: r.insertedId }
}

// --- Bookings, every state, dates relative to run day ---
const casa = locIds[0]
const snapshot = (rentalTotal, depositAmount) => ({ version: 2, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: 'payLater', rentalTotal, oneWayFee: 0, depositAmount, amountDueNow: 0, amountDueNowInPaymentCurrency: 0, quotedAt: now, fxRate: 1, fxSource: 'identity', fxAt: now })
const specs = [
  // ref, plate, driver, fromOff, toOff, lifecycle, status, price, deposit, extra
  ['GA-TEST-01', 'TEST-001', 'customer', 10, 13, 'draft', 'pending', 900, 1500, {}], // pending pay-later hold
  ['GA-TEST-02', 'TEST-003', 'sara', 5, 8, 'confirmed', 'paid', 1200, 2000, { confirmed: true, dueOff: -2, paidInFull: true }],
  ['GA-TEST-03', 'TEST-009', 'youssef', 9, 11, 'confirmed', 'reserved', 800, 2000, { confirmed: true, dueOff: 2 }], // WhatsApp declare pending
  ['GA-TEST-04', 'TEST-010', 'fatima', 0, 3, 'confirmed', 'paid', 1500, 2500, { confirmed: true, dueOff: 0, paidInFull: true, fromHour: 11 }], // pickup today
  ['GA-TEST-05', 'TEST-006', 'customer', -2, 0, 'active', 'paid', 1350, 2500, { confirmed: true, dueOff: -9, paidInFull: true, toHour: 17 }], // return today
  ['GA-TEST-06', 'TEST-001', 'sara', -7, -4, 'completed', 'paid', 900, 1500, { confirmed: true, dueOff: -14, paidInFull: true }],
  ['GA-TEST-07', 'TEST-011', 'youssef', 6, 8, 'cancelled', 'cancelled', 700, 1750, {}],
  ['GA-TEST-08', 'TEST-012', 'fatima', 2, 5, 'confirmed', 'reserved', 1140, 1900, { confirmed: true, dueOff: -1 }], // deadline passed, unpaid
  ['GA-TEST-09', 'TEST-013', 'customer', -3, -1, 'returnReview', 'paid', 2700, 4500, { confirmed: true, dueOff: -10, paidInFull: true }],
]
const bookingIds = {}
for (const [ref, plate, driver, fromOff, toOff, lifecycle, status, price, deposit, extra] of specs) {
  const doc = {
    supplier: ownerId, car: carIds[plate], driver: driverIds[driver],
    pickupLocation: casa, dropOffLocation: casa,
    from: day(fromOff, extra.fromHour ?? 10), to: day(toOff, extra.toHour ?? 10),
    lifecycle, status, cancellation: status === 'cancelled', amendments: false,
    theftProtection: false, collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    price, oneWayFee: 0, cancelRequest: false, amendRequest: false,
    cancellationRecord: { refundProviderReferences: [], voidedChargeIds: [] },
    partialCancelRefund: { legs: [] },
    sessionId: `ga-test-seed-${ref.toLowerCase()}`,
    isDeposit: false, isPayedInFull: !!extra.paidInFull, ledgerVersion: 0,
    financialSnapshot: snapshot(price, deposit),
    amendmentHistory: [], trashHistory: [], reference: ref, updatedAt: now,
  }
  if (extra.confirmed) { doc.confirmedAt = day(Math.min(fromOff - 7, -1)); doc.confirmedBy = ownerId; doc.paymentDueBy = day(extra.dueOff) }
  const existing = await bookings.findOne({ reference: ref })
  if (existing) {
    // R18 — $set seed fields only; app-attached state (signatures,
    // depositSettlement, overpaidDisposition, closeWithBalance,
    // cancellation stamps, WhatsApp claim state) survives a re-run.
    const preserved = {}
    for (const k of ['signature', 'depositSettlement', 'overpaidDisposition', 'closeWithBalance']) {
      if (existing[k] !== undefined) preserved[k] = existing[k]
    }
    if (existing.cancellationRecord?.cancelledAt) preserved.cancellationRecord = existing.cancellationRecord
    await bookings.updateOne({ _id: existing._id }, { $set: { ...doc, ...preserved } })
    bookingIds[ref] = existing._id
  } else {
    const r = await bookings.insertOne({ ...doc, createdAt: now, __v: 0 })
    bookingIds[ref] = r.insertedId
  }
}

// --- Payments (upsert by idempotencyKey) ---
async function upsertPayment(key, fields) {
  const doc = { supplier: ownerId, currency: 'MAD', direction: 'credit', source: 'manual', status: 'posted', idempotencyKey: key, actor: ownerId, reference: '', note: '', updatedAt: now, ...fields }
  const existing = await payments.findOne({ idempotencyKey: key })
  if (existing) { await payments.updateOne({ _id: existing._id }, { $set: doc }); return existing._id }
  const r = await payments.insertOne({ ...doc, createdAt: now, __v: 0 }); return r.insertedId
}
const pay = {}
pay.rent02 = await upsertPayment('ga-test-seed-ga-test-02-rent', { booking: bookingIds['GA-TEST-02'], date: day(-1), amount: 1200, method: 'bankTransfer', purpose: 'rent', settledAt: day(-1), reference: 'GA-TEST-02', note: 'TEST rent paid by bank transfer' })
pay.wa03 = await upsertPayment('ga-test-seed-ga-test-03-whatsapp', { booking: bookingIds['GA-TEST-03'], date: now, amount: 800, method: 'bankTransfer', purpose: 'rent', source: 'whatsapp', status: 'pending', actor: driverIds.youssef, reference: 'GA-TEST-03', note: 'WhatsApp bank-transfer declaration awaiting staff confirmation' })
pay.rent04 = await upsertPayment('ga-test-seed-ga-test-04-rent', { booking: bookingIds['GA-TEST-04'], date: day(0, 9), amount: 1500, method: 'cash', purpose: 'rent', settledAt: day(0, 9), cashSession: session._id, reference: 'GA-TEST-04', note: 'TEST rent paid cash, deposit due at pickup today' })
// QA 12 Dec — a real posted cash payment creates a linked CashMovement
// (ledger.linkLedgerCashPayment); the seed linked the session without
// one, so the drawer expected 500 instead of 500+1500 and closing with
// the true count demanded a discrepancy approval.
await db.collection('CashMovement').updateOne(
  { idempotencyKey: 'cash-ga-test-seed-ga-test-04-rent' },
  { $set: { supplier: ownerId, session: session._id, account: 'cash', currency: 'MAD', date: day(0, 9), direction: 'in', amount: 1500, source: 'rentalPayment', status: 'confirmed', rentalPayment: pay.rent04, purpose: 'rent', reference: 'GA-TEST-04', note: 'TEST rent paid cash, deposit due at pickup today', actor: ownerId, updatedAt: now }, $setOnInsert: { createdAt: now, __v: 0 } },
  { upsert: true },
)
pay.rent05 = await upsertPayment('ga-test-seed-ga-test-05-rent', { booking: bookingIds['GA-TEST-05'], date: day(-2), amount: 1350, method: 'cash', purpose: 'rent', settledAt: day(-2), reference: 'GA-TEST-05' })
pay.dep05 = await upsertPayment('ga-test-seed-ga-test-05-deposit', { booking: bookingIds['GA-TEST-05'], date: day(-2), amount: 2500, method: 'cash', purpose: 'deposit', settledAt: day(-2), reference: 'GA-TEST-05', note: 'TEST deposit held, return today' })
pay.rent06 = await upsertPayment('ga-test-seed-ga-test-06-rent', { booking: bookingIds['GA-TEST-06'], date: day(-7), amount: 900, method: 'cash', purpose: 'rent', settledAt: day(-7), reference: 'GA-TEST-06' })
pay.dep06 = await upsertPayment('ga-test-seed-ga-test-06-deposit', { booking: bookingIds['GA-TEST-06'], date: day(-7), amount: 1500, method: 'cash', purpose: 'deposit', settledAt: day(-7), reference: 'GA-TEST-06' })
pay.dep06ret = await upsertPayment('ga-test-seed-ga-test-06-deposit-return', { booking: bookingIds['GA-TEST-06'], date: day(-4), amount: 1500, method: 'cash', purpose: 'deposit', direction: 'debit', settledAt: day(-4), reference: 'GA-TEST-06', note: 'TEST deposit returned in cash at return' })
pay.rent09 = await upsertPayment('ga-test-seed-ga-test-09-rent', { booking: bookingIds['GA-TEST-09'], date: day(-3), amount: 2700, method: 'cash', purpose: 'rent', settledAt: day(-3), reference: 'GA-TEST-09' })
pay.dep09 = await upsertPayment('ga-test-seed-ga-test-09-deposit', { booking: bookingIds['GA-TEST-09'], date: day(-3), amount: 4500, method: 'cash', purpose: 'deposit', settledAt: day(-3), reference: 'GA-TEST-09', note: 'TEST deposit held, in return review' })

await bookings.updateOne({ _id: bookingIds['GA-TEST-06'] }, { $set: { depositSettlement: { heldAmount: 1500, keptAmount: 0, returnedAmount: 1500, method: 'cash', note: 'TEST deposit returned in cash at return', recordedBy: ownerId, recordedAt: day(-4), returnedPaymentIds: [pay.dep06ret], keptPaymentIds: [] } } })

// --- Inspections for active / returnReview / completed ---
async function upsertInspection(ref, type, occurredAt, odometer, fuelLevel) {
  const booking = bookingIds[ref]
  const spec = specs.find(s => s[0] === ref)
  const doc = { supplier: ownerId, booking, car: carIds[spec[1]], type, occurredAt, odometer, fuelLevel, condition: 'TEST inspection - no damage', photoFiles: [], checklist: { spareWheelAndTools: true, radio: true, washed: true }, actor: ownerId, updatedAt: now }
  const existing = await db.collection('ContractInspection').findOne({ booking, type })
  if (existing) await db.collection('ContractInspection').updateOne({ _id: existing._id }, { $set: doc })
  else await db.collection('ContractInspection').insertOne({ ...doc, createdAt: now, __v: 0 })
}
await upsertInspection('GA-TEST-05', 'handover', day(-2), 42000, 100)
await upsertInspection('GA-TEST-06', 'handover', day(-7), 50000, 100)
await upsertInspection('GA-TEST-06', 'return', day(-4), 50300, 90)
await upsertInspection('GA-TEST-09', 'handover', day(-3), 30000, 100)
await upsertInspection('GA-TEST-09', 'return', day(-1), 30800, 70)

// --- Invoices (upsert by number) ---
async function upsertInvoice(number, fields) {
  const doc = { supplier: ownerId, number, currency: 'MAD', taxAmount: 0, taxRate: null, taxOverride: false, updatedAt: now, ...fields }
  const existing = await invoices.findOne({ number })
  if (existing) await invoices.updateOne({ _id: existing._id }, { $set: doc })
  else await invoices.insertOne({ ...doc, createdAt: now, __v: 0 })
}
await upsertInvoice('TEST-INV-001', { booking: bookingIds['GA-TEST-06'], status: 'issued', subtotal: 900, total: 900, paidAmount: 900, paymentStatus: 'paid', payments: [pay.rent06], issuedAt: day(-4), issuedBy: ownerId })
await upsertInvoice('TEST-INV-002', { booking: bookingIds['GA-TEST-02'], status: 'draft', subtotal: 1200, total: 1200, paidAmount: 1200, paymentStatus: 'paid', payments: [pay.rent02] })
await upsertInvoice('TEST-INV-003', { booking: bookingIds['GA-TEST-08'], status: 'issued', subtotal: 1140, total: 1140, paidAmount: 0, paymentStatus: 'unpaid', payments: [], issuedAt: day(-1), issuedBy: ownerId })

const summary = {
  db: db.databaseName, runAt: now.toISOString(),
  users: await users.countDocuments(), cars: await cars.countDocuments({ supplier: ownerId }),
  locations: locIds.length, bookings: await bookings.countDocuments({ supplier: ownerId }),
  testBookings: await bookings.countDocuments({ reference: /^GA-TEST-/ }),
  payments: await payments.countDocuments({ supplier: ownerId }),
  invoices: await invoices.countDocuments({ supplier: ownerId }),
  memberships: await db.collection('AgencyMembership').countDocuments({ supplier: ownerId, status: 'active' }),
  openCashSessions: await db.collection('CashSession').countDocuments({ supplier: ownerId, status: 'open' }),
  whatsappPending: await payments.countDocuments({ supplier: ownerId, source: 'whatsapp', status: 'pending' }),
}
console.log(JSON.stringify(summary, null, 2))
await mongoose.disconnect()
