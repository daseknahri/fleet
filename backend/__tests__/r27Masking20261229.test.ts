import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyMembership from '../src/models/AgencyMembership'
import BankDetails from '../src/models/BankDetails'
import Approval from '../src/models/Approval'
import ContractCharge from '../src/models/ContractCharge'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import { maskMoneyForRole } from '../src/utils/moneyMasking'

// GA R27 masking lane (gap-hunt #1, #7, #8):
//  #1 Mechanic booking detail leaked nested money + agency IBAN/RIB
//     (whatsappPayment, postedPayments/refundableDeposit,
//     financialSnapshot payment-currency twin + fxRate, populated
//     car prices, supplier rib/priceChangeRate). The mask is now
//     deep; sibling list/picker/dashboard/calendar/confirmed-unpaid/
//     charges surfaces are pinned here too.
//  #7 Global search (and the booking picker) matched drivers by
//     phone/WhatsApp/email fragment for roles without ReadClients -
//     a client-identity oracle. Phone matching now needs ReadClients.
//  #8 Approval recovery retry bypassed the self-approval guard and
//     the trashed-booking wall, and re-notified the requester on
//     every retry. Same walls on recovery + decisionNotifiedAt claim.
// All fixtures synthetic, removed by exact ID in afterAll.

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  bankDetails: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  approvals: [] as mongoose.Types.ObjectId[],
  charges: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let driver: any
let car: any
let booking: any
const staff: Record<string, any> = {}
const tokens: Record<string, string> = {}
let ownerToken = ''

const DRIVER_PHONE = '+212612349876'
const IBAN = 'MA64011519000001205000534921'
const RIB = '011519000001205000534921'

const FORBIDDEN_KEYS = [
  'whatsappPayment', 'bankDetails', 'pendingClaim', 'amountDue',
  'chargeAmountDue', 'iban', 'rib', 'swiftBic', 'postedPayments',
  'refundableDeposit', 'amountDueNowInPaymentCurrency', 'fxRate',
  'price', 'originalPrice', 'outstandingBalance', 'depositHeld',
  'depositDue', 'depositPaid', 'rentOutstanding', 'cashToCollect',
  'rentalTotal', 'depositAmount', 'amountDueNow', 'dailyPrice',
  'deposit', 'fee', 'franchiseAmount', 'franchiseReducedAmount',
  'priceChangeRate', 'amount', 'oneWayFee', 'deliveryFee',
  'collectionFee', 'paymentIntentId', 'rentalTotalBefore',
  'rentalTotalAfter', 'priceDelta', 'basisDailyRate', 'devisAmount',
  'clientLiability', 'keptAmount', 'returnedAmount', 'heldAmount',
]

const deepKeys = (value: unknown, into = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) {
    value.forEach((item) => deepKeys(item, into))
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      into.add(key)
      deepKeys(inner, into)
    }
  }
  return into
}

const expectNoMoneyKeys = (body: unknown) => {
  const keys = deepKeys(body)
  for (const forbidden of FORBIDDEN_KEYS) {
    expect(keys.has(forbidden)).toBe(false)
  }
  const json = JSON.stringify(body)
  expect(json).not.toContain(IBAN)
  expect(json).not.toContain(RIB)
}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r27-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R27 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  ids.users.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)
  staff[label] = user
  tokens[label] = await authHelper.encryptJWT({ id: user._id.toString() })
  return user
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier, {
    whatsappNumber: '+212 6 98 76 54 32', rib: RIB, priceChangeRate: 5,
  })
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  await makeStaff('readonly', bookcarsTypes.AgencyRole.ReadOnly)

  driver = await makeUser('driver', bookcarsTypes.UserType.User, {
    fullName: `R27 Driver ${suffix}`, phone: DRIVER_PHONE, whatsappNumber: DRIVER_PHONE,
    supplier: supplier._id,
  })

  const bankDetails = await BankDetails.create({
    supplier: supplier._id, accountHolder: 'GA R27 SARL', bankName: 'Test Bank',
    iban: IBAN, swiftBic: 'BCMAMAMC',
  } as any)
  ids.bankDetails.push(bankDetails._id)

  const value = await LocationValue.create({ language: 'en', value: `GA R27 ${suffix}` })
  ids.locationValues.push(value._id)
  const location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  ids.locations.push(location._id)

  car = await Car.create({
    name: `GA R27 Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    licensePlate: '77777-B-7',
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 50, amendments: 40, theftProtection: 30,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  ids.cars.push(car._id)

  booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(Date.now() + 2 * 86400000), to: new Date(Date.now() + 5 * 86400000),
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    price: 900, originalPrice: 1000, oneWayFee: 60,
    reference: `R27-${suffix}`,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    delivery: { requested: true, address: 'R27 delivery street', phone: DRIVER_PHONE, fee: 70 },
    returnCollection: { requested: true, address: 'R27 collection street', phone: DRIVER_PHONE, fee: 65 },
    insurance: {
      franchiseAmount: 7000, franchiseReducedAmount: 300,
      franchiseBuybackDailyRate: 45, depositAmount: 1500,
    },
    damage: { devisAmount: 2200, clientLiability: 700, mechanicName: 'R27 mechanic' },
    amendmentHistory: [{
      at: new Date(), reason: 'R27 amend',
      rentalTotalBefore: 800, rentalTotalAfter: 900, priceDelta: 100, basisDailyRate: 300,
    }],
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'EUR',
      mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal: 900, depositAmount: 1500, amountDueNow: 900,
      amountDueNowInPaymentCurrency: 82.5, fxRate: 0.0916,
      oneWayFee: 60, deliveryFee: 70, collectionFee: 65,
      quotedAt: new Date(),
    },
  } as any)
  ids.bookings.push(booking._id)

  const claim = await RentalPayment.create({
    supplier: supplier._id, booking: booking._id, date: new Date(),
    amount: 450, currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.WhatsApp,
    status: bookcarsTypes.RentalPaymentStatus.Pending,
    reference: `R27-claim-${suffix}`,
  } as any)
  ids.payments.push(claim._id)
})

afterAll(async () => {
  await Approval.deleteMany({ _id: { $in: ids.approvals } })
  await ContractCharge.deleteMany({ _id: { $in: ids.charges } })
  await Notification.deleteMany({ user: { $in: ids.users } })
  await NotificationCounter.deleteMany({ user: { $in: ids.users } })
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await BankDetails.deleteMany({ _id: { $in: ids.bankDetails } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R27 #1 - deep mechanic money masking (unit)', () => {
  it('deletes money/bank keys at any depth, keeps operations data, never mutates', () => {
    const when = new Date()
    const oid = new mongoose.Types.ObjectId()
    const row: Record<string, unknown> = {
      _id: oid, reference: 'R27-UNIT', from: when, cancellation: false,
      price: 900,
      whatsappPayment: { amountDue: 900, bankDetails: { iban: IBAN }, rib: RIB },
      postedPayments: 100, refundableDeposit: 1500,
      financialSnapshot: { rentalTotal: 900, amountDueNowInPaymentCurrency: 82.5, fxRate: 0.09, baseCurrency: 'MAD' },
      car: { name: 'Car', dailyPrice: 300, deposit: 1500, cancellation: 50 },
      supplier: { fullName: 'Agency', rib: RIB, priceChangeRate: 5 },
      delivery: { requested: true, address: 'Street', fee: 70 },
      amendmentHistory: [{ rentalTotalBefore: 800, reason: 'amend' }],
      agent: { mode: 'percent', value: 10, amount: 90 },
    }
    const masked = maskMoneyForRole(row, 'mechanic') as Record<string, any>
    expectNoMoneyKeys(masked)
    expect(masked.moneyMasked).toBe(true)
    expect(masked.reference).toBe('R27-UNIT')
    expect(masked.cancellation).toBe(false)
    expect(masked.car.name).toBe('Car')
    expect(masked.delivery.address).toBe('Street')
    expect(masked.financialSnapshot.baseCurrency).toBe('MAD')
    expect(masked.from).toBe(when)
    expect(String(masked._id)).toBe(String(oid))
    // Original untouched.
    expect((row.whatsappPayment as any).amountDue).toBe(900)
    expect(row.price).toBe(900)
  })

  it('owner/manager/counter/accountant/readOnly rows are returned unchanged', () => {
    const row = { price: 900, whatsappPayment: { amountDue: 900 } }
    for (const role of ['owner', 'manager', 'counterAgent', 'accountant', 'readOnly', undefined]) {
      expect(maskMoneyForRole(row, role)).toBe(row)
    }
  })
})

describe('R27 #1 - booking detail role matrix', () => {
  const getDetail = (token: string) => appRequest(app)
    .get(`/api/booking/${booking._id}/en`)
    .set(env.X_ACCESS_TOKEN, token)

  it('mechanic detail: no money/bank key anywhere, operations data intact', async () => {
    const res = await getDetail(tokens.mechanic)
    expect(res.status).toBe(200)
    expectNoMoneyKeys(res.body)
    expect(res.body.moneyMasked).toBe(true)
    expect(res.body.reference).toBe(booking.reference)
    expect(res.body.car.name).toContain('GA R27 Car')
    expect(res.body.driver.fullName).toContain('R27 Driver')
    expect(res.body.delivery.address).toBe('R27 delivery street')
    expect(res.body.cancellation).toBe(false)
  })

  it.each([
    ['owner', () => ownerToken],
    ['manager', () => tokens.manager],
    ['counter', () => tokens.counter],
    ['accountant', () => tokens.accountant],
    ['readonly', () => tokens.readonly],
  ])('%s detail unchanged: whatsapp amounts, IBAN/RIB, posted/refundable, FX snapshot', async (_label, token) => {
    const res = await getDetail(token())
    expect(res.status).toBe(200)
    expect(res.body.whatsappPayment.amountDue).toBeGreaterThan(0)
    expect(res.body.whatsappPayment.bankDetails.iban).toBe(IBAN)
    expect(res.body.whatsappPayment.rib).toBe(RIB)
    expect(res.body.whatsappPayment.pendingClaim.amount).toBe(450)
    expect(res.body.postedPayments).toBeDefined()
    expect(res.body.refundableDeposit).toBe(1500)
    expect(res.body.financialSnapshot.amountDueNowInPaymentCurrency).toBe(82.5)
    expect(res.body.financialSnapshot.fxRate).toBe(0.0916)
    expect(res.body.price).toBe(900)
    expect(res.body.moneyMasked).toBeUndefined()
  })
})

describe('R27 #1 - sibling list/search surfaces', () => {
  it('getBookings list: mechanic rows deep-masked, owner rows keep money', async () => {
    const payload = { suppliers: [supplier._id.toString()], statuses: [bookcarsTypes.BookingStatus.Reserved] }
    const mechanicRes = await appRequest(app).post('/api/bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic).send(payload)
    expect(mechanicRes.status).toBe(200)
    const mechanicRows = mechanicRes.body[0].resultData
    expect(mechanicRows.some((r: any) => r.reference === booking.reference)).toBe(true)
    expectNoMoneyKeys(mechanicRows)

    const ownerRes = await appRequest(app).post('/api/bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, ownerToken).send(payload)
    expect(ownerRes.status).toBe(200)
    const ownerRow = ownerRes.body[0].resultData.find((r: any) => r.reference === booking.reference)
    expect(ownerRow.price).toBe(900)
    expect(ownerRow.car.dailyPrice).toBe(300)
  })

  it('picker: mechanic row masked + driver contact stripped; counter keeps both', async () => {
    const mechanicRes = await appRequest(app).post('/api/bookings/picker')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({ suppliers: [supplier._id.toString()], query: booking.reference })
    expect(mechanicRes.status).toBe(200)
    expect(mechanicRes.body.rows).toHaveLength(1)
    expectNoMoneyKeys(mechanicRes.body.rows)
    expect(mechanicRes.body.rows[0].driver.email).toBeUndefined()
    expect(mechanicRes.body.rows[0].driver.phone).toBeUndefined()
    expect(mechanicRes.body.rows[0].driver.fullName).toContain('R27 Driver')

    const counterRes = await appRequest(app).post('/api/bookings/picker')
      .set(env.X_ACCESS_TOKEN, tokens.counter)
      .send({ suppliers: [supplier._id.toString()], query: booking.reference })
    expect(counterRes.status).toBe(200)
    expect(counterRes.body.rows[0].price).toBe(900)
    expect(counterRes.body.rows[0].driver.phone).toBe(DRIVER_PHONE)
  })

  it('dashboard queue + calendar: mechanic sees operations rows without money', async () => {
    const queue = await appRequest(app).post('/api/dashboard/queue')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({ suppliers: [supplier._id.toString()] })
    expect(queue.status).toBe(200)
    expectNoMoneyKeys(queue.body)

    const calendar = await appRequest(app).post('/api/calendar-bookings')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({
        suppliers: [supplier._id.toString()],
        statuses: [bookcarsTypes.BookingStatus.Reserved],
        from: new Date(Date.now() - 86400000).toISOString(),
        to: new Date(Date.now() + 10 * 86400000).toISOString(),
      })
    expect(calendar.status).toBe(200)
    const row = calendar.body.bookings.find((r: any) => r.reference === booking.reference)
    expect(row).toBeDefined()
    expect(row.delivery.address).toBe('R27 delivery street')
    expectNoMoneyKeys(calendar.body.bookings)

    const ownerCalendar = await appRequest(app).post('/api/calendar-bookings')
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({
        suppliers: [supplier._id.toString()],
        statuses: [bookcarsTypes.BookingStatus.Reserved],
        from: new Date(Date.now() - 86400000).toISOString(),
        to: new Date(Date.now() + 10 * 86400000).toISOString(),
      })
    const ownerRow = ownerCalendar.body.bookings.find((r: any) => r.reference === booking.reference)
    expect(ownerRow.delivery.fee).toBe(70)
  })

  it('confirmed-unpaid money queue reads empty for mechanic, full for owner', async () => {
    const mechanicRes = await appRequest(app).post('/api/confirmed-unpaid-bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({ suppliers: [supplier._id.toString()] })
    expect(mechanicRes.status).toBe(200)
    expect(mechanicRes.body[0].resultData).toEqual([])
    expect(mechanicRes.body[0].pageInfo[0].totalRecords).toBe(0)

    const ownerRes = await appRequest(app).post('/api/confirmed-unpaid-bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ suppliers: [supplier._id.toString()] })
    expect(ownerRes.status).toBe(200)
    const row = ownerRes.body[0].resultData.find((r: any) => r.booking?.reference === booking.reference)
    expect(row).toBeDefined()
    expect(row.outstandingBalance).toBeGreaterThan(0)
  })

  it('contract charges list: mechanic amount masked, owner amount present', async () => {
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: booking._id,
      type: bookcarsTypes.ContractChargeType.Fee, reason: 'R27 charge',
      amount: 1234, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
      requestedBy: staff.counter._id,
    } as any)
    ids.charges.push(charge._id)

    const mechanicRes = await appRequest(app)
      .get(`/api/contract-operations/${booking._id}/charges`)
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
    expect(mechanicRes.status).toBe(200)
    expectNoMoneyKeys(mechanicRes.body)
    expect(mechanicRes.body[0].moneyMasked).toBe(true)

    const ownerRes = await appRequest(app)
      .get(`/api/contract-operations/${booking._id}/charges`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
    expect(ownerRes.status).toBe(200)
    expect(ownerRes.body[0].amount).toBe(1234)
  })
})

describe('R27 #7 - client-phone search oracle needs ReadClients', () => {
  const search = (token: string, keyword: string) => appRequest(app)
    .post('/api/global-search')
    .set(env.X_ACCESS_TOKEN, token)
    .send({ keyword, suppliers: [supplier._id.toString()] })

  it('mechanic: phone fragment finds nothing; plate and driver name still find the booking', async () => {
    const byPhone = await search(tokens.mechanic, '612349876')
    expect(byPhone.status).toBe(200)
    expect(byPhone.body.bookings).toEqual([])
    expect(byPhone.body.clients).toEqual([])

    const byPlate = await search(tokens.mechanic, '77777')
    expect(byPlate.body.bookings.some((b: any) => b.label === booking.reference)).toBe(true)

    const byName = await search(tokens.mechanic, 'R27 Driver')
    expect(byName.body.bookings.some((b: any) => b.label === booking.reference)).toBe(true)
    expect(byName.body.clients).toEqual([])
  })

  it('counter (ReadClients): phone fragment finds booking and client, unchanged', async () => {
    const byPhone = await search(tokens.counter, '612349876')
    expect(byPhone.status).toBe(200)
    expect(byPhone.body.bookings.some((b: any) => b.label === booking.reference)).toBe(true)
    expect(byPhone.body.clients.length).toBeGreaterThan(0)
  })

  it('picker: mechanic phone/email query finds nothing; counter phone query finds the row', async () => {
    const mechanicByPhone = await appRequest(app).post('/api/bookings/picker')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({ suppliers: [supplier._id.toString()], query: '612349876' })
    expect(mechanicByPhone.status).toBe(200)
    expect(mechanicByPhone.body.rows).toEqual([])

    const mechanicByEmail = await appRequest(app).post('/api/bookings/picker')
      .set(env.X_ACCESS_TOKEN, tokens.mechanic)
      .send({ suppliers: [supplier._id.toString()], query: driver.email })
    expect(mechanicByEmail.body.rows).toEqual([])

    const counterByPhone = await appRequest(app).post('/api/bookings/picker')
      .set(env.X_ACCESS_TOKEN, tokens.counter)
      .send({ suppliers: [supplier._id.toString()], query: '612349876' })
    expect(counterByPhone.body.rows.some((r: any) => r.reference === booking.reference)).toBe(true)
  })
})

describe('R27 #8 - approval recovery guards + single notification', () => {
  const makeDiverged = async (label: string, opts: {
    requestedBy: any, bookingId?: mongoose.Types.ObjectId, decisionNotifiedAt?: Date,
  }) => {
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: opts.bookingId || booking._id,
      type: bookcarsTypes.ContractChargeType.Fee, reason: `R27 ${label}`,
      amount: 11000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Pending,
      requestedBy: opts.requestedBy._id,
    } as any)
    ids.charges.push(charge._id)
    const approval = await Approval.create({
      supplier: supplier._id, subject: charge._id.toString(), subjectType: 'contract-charge',
      amount: 11000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
      requestedBy: opts.requestedBy._id, decidedBy: supplier._id, decidedAt: new Date(),
      decisionReason: 'R27 owner decision',
      ...(opts.decisionNotifiedAt ? { decisionNotifiedAt: opts.decisionNotifiedAt } : {}),
    } as any)
    ids.approvals.push(approval._id)
    return { charge, approval }
  }

  const decide = (approvalId: string, token: string) => appRequest(app)
    .post(`/api/approvals/${approvalId}/decide`)
    .set(env.X_ACCESS_TOKEN, token)
    .send({ decision: 'approved', reason: 'R27 recovery retry' })

  const approvalNotes = (approvalId: string) => Notification.find({
    subjectType: 'approval', subjectId: approvalId,
  }).lean()

  it('manager-requested, owner-approved, settle-failed: manager retry 403, owner settles once, requester notified exactly once', async () => {
    const { charge, approval } = await makeDiverged('self recovery', { requestedBy: staff.manager })

    const managerRetry = await decide(approval._id.toString(), tokens.manager)
    expect(managerRetry.status).toBe(403)
    expect((await ContractCharge.findById(charge._id).lean())?.status)
      .toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(0)

    const ownerRetry = await decide(approval._id.toString(), ownerToken)
    expect(ownerRetry.status).toBe(200)
    expect((await ContractCharge.findById(charge._id).lean())?.status)
      .toBe(bookcarsTypes.ApprovalDecision.Approved)
    const notes = await approvalNotes(approval._id.toString())
    expect(notes).toHaveLength(1)
    expect(notes[0].user.toString()).toBe(staff.manager._id.toString())
    expect((await Approval.findById(approval._id).lean())?.decisionNotifiedAt).toBeDefined()

    const again = await decide(approval._id.toString(), ownerToken)
    expect(again.status).toBe(404)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(1)
  })

  it('already-notified divergence: recovery settles without a duplicate notification', async () => {
    const { charge, approval } = await makeDiverged('already notified', {
      requestedBy: staff.counter, decisionNotifiedAt: new Date(),
    })
    const recovered = await decide(approval._id.toString(), ownerToken)
    expect(recovered.status).toBe(200)
    expect((await ContractCharge.findById(charge._id).lean())?.status)
      .toBe(bookcarsTypes.ApprovalDecision.Approved)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(0)
  })

  it('trashed booking: recovery retry is 409 and settles nothing', async () => {
    const trashed = await Booking.create({
      supplier: supplier._id, car: car._id, driver: driver._id,
      pickupLocation: booking.pickupLocation, dropOffLocation: booking.dropOffLocation,
      from: new Date(Date.now() + 20 * 86400000), to: new Date(Date.now() + 22 * 86400000),
      status: bookcarsTypes.BookingStatus.Reserved, price: 600,
      reference: `R27-TRASH-${suffix}`, deletedAt: new Date(),
      cancellation: false, amendments: false, theftProtection: false,
      collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    } as any)
    ids.bookings.push(trashed._id)
    const { charge, approval } = await makeDiverged('trashed recovery', {
      requestedBy: staff.counter, bookingId: trashed._id,
    })
    const res = await decide(approval._id.toString(), ownerToken)
    expect(res.status).toBe(409)
    expect((await ContractCharge.findById(charge._id).lean())?.status)
      .toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(0)
  })

  it('normal decide notifies once and stamps decisionNotifiedAt; retry stays silent', async () => {
    const approval = await Approval.create({
      supplier: supplier._id, subject: booking._id.toString(), subjectType: 'booking',
      amount: 11000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Pending,
      requestedBy: staff.counter._id, reason: 'R27 normal decide',
    } as any)
    ids.approvals.push(approval._id)

    const decided = await decide(approval._id.toString(), tokens.manager)
    expect(decided.status).toBe(200)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(1)
    expect((await Approval.findById(approval._id).lean())?.decisionNotifiedAt).toBeDefined()

    const retry = await decide(approval._id.toString(), tokens.manager)
    expect(retry.status).toBe(404)
    expect(await approvalNotes(approval._id.toString())).toHaveLength(1)
  })
})
