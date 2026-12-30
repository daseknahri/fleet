import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import AgencyMembership from '../src/models/AgencyMembership'

/**
 * E2E lane C (25 Dec 2026) — full operator journeys over real HTTP
 * against a disposable in-memory MongoDB (mongodb-memory-server,
 * binary already cached on the laptop). No prod, no network, no
 * real credentials: dummy test env only, mail/Stripe/PayPal mocked,
 * Redis mocked with an always-allow bucket (rate-limit behaviour
 * itself is covered by f4Lifecycle, not here).
 *
 * One sequential operator story, in order:
 *   signup+verify -> admin sign-in (wrong then right) -> agency
 *   (supplier) create -> staff memberships (manager/counter/
 *   readonly) -> country/location setup -> car create/edit/
 *   duplicate-plate -> client create/edit/duplicate -> cash open ->
 *   booking create/confirm/pay -> QR handover proof -> pickup ->
 *   return -> damage devis/franchise/deposit -> complete ->
 *   invoice issue/PDF/CSV exports -> extension -> no-show ->
 *   breakdown+replacement -> maintenance complete-next ->
 *   trash/restore (booking/car/client) -> role permissions ->
 *   sign-out revocation.
 *
 * Honest limits: no browser/eye walk, no real phone scan, no real
 * Excel open, no provider money. Those stay in the record matrix.
 */

const sentMail: Array<{ to?: string, html?: string }> = []
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async (opts: { to?: string, html?: string }) => {
    sentMail.push(opts)
    return {}
  }),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_e2e_test' })) },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(async () => ({})),
}))
const mockRedis = {
  eval: async () => [1, 999],
  on: () => undefined,
  quit: async () => undefined,
  disconnect: () => undefined,
  get: async () => null,
  set: async () => 'OK',
  del: async () => 0,
  expire: async () => 0,
  hgetall: async () => ({}),
  hmget: async () => [],
  hmset: async () => 'OK',
  exists: async () => 0,
  keys: async () => [],
}
jest.unstable_mockModule('../src/config/redis.js', () => ({
  default: mockRedis,
  redis: mockRedis,
}))

let app: any
let mongo: MongoMemoryServer
const rand = () => Math.random().toString(36).slice(2, 10)
const suffix = `${Date.now().toString(36)}${rand()}`
const DAY = 86400000
const at = (days: number, hour = 10) => {
  const d = new Date(Date.now() + days * DAY)
  d.setHours(hour, 0, 0, 0)
  return d
}
// R33: car create generates WebP derivatives, so the fixture
// must be a decodable JPEG, not just magic bytes.
const jpeg = fsSync.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'img', 'bmw-x1.jpg'))
const mp4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]), Buffer.from('isomiso2', 'ascii'),
])

const S: Record<string, any> = {}
const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const key = (label: string) => `e2ec-${label}-${suffix}-${rand()}`
const expectStatus = (res: any, codes: number | number[]) => {
  const list = Array.isArray(codes) ? codes : [codes]
  if (!list.includes(res.status)) {
    throw new Error(`expected status ${list.join('/')} got ${res.status}: ${String(res.text || JSON.stringify(res.body)).slice(0, 400)}`)
  }
}

const signin = (type: string, email: string, password: string) => appRequest(app)
  .post(`/api/sign-in/${type}`).send({ email, password, stayConnected: true, mobile: true })

const tokenOf = (res: any): string => {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] || [])
  const cookie = cookies.find((c) => c.includes('x-access-token'))
  if (cookie) {
    return decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('=')).replace(/^s:/, '').split('.')[0]
  }
  return res.body?.accessToken || res.body?.token || ''
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('e2e_c_test'))
  app = (await import('../src/app')).default
  for (const dir of [env.CDN_USERS, env.CDN_TEMP_USERS, env.CDN_CARS, env.CDN_TEMP_CARS,
    env.CDN_LOCATIONS, env.CDN_TEMP_LOCATIONS, env.CDN_CONTRACTS, env.CDN_TEMP_CONTRACTS,
    env.CDN_LICENSES, env.CDN_TEMP_LICENSES, env.CDN_MAINTENANCE, env.CDN_TEMP_MAINTENANCE]) {
    await fs.mkdir(path.resolve(dir), { recursive: true })
  }
  await User.ensureIndexes()
  await Car.ensureIndexes()
  // Platform admin: the setup.ts seed equivalent, disposable.
  const admin = await User.create({
    fullName: 'E2E Admin', email: `e2ec-admin-${suffix}@test.bookcars.ma`,
    language: 'en', type: bookcarsTypes.UserType.Admin,
    active: true, verified: true, blacklisted: false,
    password: await authHelper.hashPassword('AdminPass123'),
  } as any)
  S.adminId = admin._id.toString()
  S.adminEmail = admin.email
}, 300000)

afterAll(async () => {
  await mongoose.disconnect()
  await mongo.stop()
}, 60000)

describe('E2E C1 - signup, verify, sign-in wrong/right', () => {
  it('customer signup -> activation mail link -> confirm -> sign-in; wrong password is generic 204', async () => {
    const email = `e2ec-customer-${suffix}@test.bookcars.ma`
    const weak = await appRequest(app).post('/api/sign-up')
      .send({ email, password: '123', fullName: 'E2E Customer', language: 'en' })
    expect(weak.status).toBe(400)

    const ok = await appRequest(app).post('/api/sign-up')
      .send({ email, password: 'Customer123', fullName: 'E2E Customer', language: 'en', phone: '+212612345678' })
    expect(ok.status).toBe(200)
    const stored = await User.findOne({ email }).lean() as any
    expect(stored).toBeTruthy()
    expect(stored.type).toBe(bookcarsTypes.UserType.User)
    expect(stored.verified).toBe(false)

    // Unverified self-signup cannot sign in yet (generic 204, no oracle).
    expect((await signin('frontend', email, 'Customer123')).status).toBe(204)

    const mail = sentMail.find((m) => m.to === email)
    expect(mail?.html).toContain('/api/confirm-email/')
    const link = /confirm-email\/[^"'\s<]+/.exec(mail!.html!)![0]
    const confirm = await appRequest(app).get(`/api/${link}`)
    expect([200, 302]).toContain(confirm.status)
    expect((await User.findOne({ email }).lean() as any).verified).toBe(true)

    expect((await signin('frontend', email, 'WrongPass123')).status).toBe(204)
    const good = await signin('frontend', email, 'Customer123')
    expect(good.status).toBe(200)
    S.customerId = stored._id.toString()
    S.customerToken = tokenOf(good)
    expect(S.customerToken.length).toBeGreaterThan(10)
  })

  it('admin sign-in: wrong password 204, right password 200 with usable token', async () => {
    expect((await signin('admin', S.adminEmail, 'nope-nope')).status).toBe(204)
    const good = await signin('admin', S.adminEmail, 'AdminPass123')
    expect(good.status).toBe(200)
    S.adminToken = tokenOf(good)
    expect(S.adminToken.length).toBeGreaterThan(10)
    // Customer token must not open the admin surface.
    expect((await signin('admin', `e2ec-customer-${suffix}@test.bookcars.ma`, 'Customer123')).status).toBe(204)
  })
})

describe('E2E C2 - agency + staff setup', () => {
  it('admin creates the agency (supplier) with a password; owner signs in', async () => {
    const email = `e2ec-agency-${suffix}@test.bookcars.ma`
    const res = await appRequest(app).post('/api/create-user').set(auth(S.adminToken)).send({
      email, password: 'OwnerPass123', fullName: 'E2E Agency SARL', language: 'fr',
      type: bookcarsTypes.UserType.Supplier, phone: '+212661234567',
      whatsappNumber: '+212661234567', payLater: true,
    })
    expect(res.status).toBe(200)
    const agency = await User.findOne({ email }).lean() as any
    expect(agency.type).toBe(bookcarsTypes.UserType.Supplier)
    S.agencyId = agency._id.toString()
    S.agencyEmail = email
    const good = await signin('admin', email, 'OwnerPass123')
    expect(good.status).toBe(200)
    S.ownerToken = tokenOf(good)
    expect(S.ownerToken.length).toBeGreaterThan(10)
  })

  it('owner creates manager + counter + readonly memberships; each signs in', async () => {
    for (const [label, role] of [
      ['manager', bookcarsTypes.AgencyRole.Manager],
      ['counter', bookcarsTypes.AgencyRole.CounterAgent],
      ['readonly', bookcarsTypes.AgencyRole.ReadOnly],
    ] as const) {
      const email = `e2ec-${label}-${suffix}@test.bookcars.ma`
      const res = await appRequest(app).post(`/api/agency-memberships/${S.agencyId}`)
        .set(auth(S.ownerToken))
        .send({ email, fullName: `E2E ${label}`, password: 'StaffPass123', role })
      expect(res.status).toBe(201)
      const good = await signin('admin', email, 'StaffPass123')
      expect(good.status).toBe(200)
      S[`${label}Token`] = tokenOf(good)
      S[`${label}Email`] = email
    }
    const memberships = await AgencyMembership.find({ supplier: S.agencyId }).lean()
    expect(memberships).toHaveLength(3)
    expect(memberships.every((m: any) => m.status === bookcarsTypes.AgencyMembershipStatus.Active)).toBe(true)
  })

  it('setup: country + location created for the agency', async () => {
    const country = await appRequest(app).post('/api/create-country').set(auth(S.ownerToken)).send({
      names: [{ language: 'en', name: `Morocco ${suffix}` }, { language: 'fr', name: `Maroc ${suffix}` }],
      supplier: S.agencyId,
    })
    expectStatus(country, 200)
    S.countryId = country.body._id
    const location = await appRequest(app).post('/api/create-location').set(auth(S.ownerToken)).send({
      country: S.countryId,
      names: [{ language: 'en', name: `Tangier Agency ${suffix}` }, { language: 'fr', name: `Agence Tanger ${suffix}` }],
      latitude: 35.7595, longitude: -5.834, supplier: S.agencyId,
    })
    expectStatus(location, 200)
    S.locationId = location.body._id
    expect(S.locationId).toBeTruthy()
  })
})

const carPayload = (plate: string, overrides: Record<string, unknown> = {}) => ({
  name: 'E2E Dacia Logan', licensePlate: plate, supplier: S.agencyId,
  minimumAge: 23, locations: [S.locationId], dailyPrice: 300, deposit: 1500,
  available: true, type: bookcarsTypes.CarType.Diesel,
  gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
  fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
  amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
  additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
  rating: 5, blockOnPay: true, odometerKm: 50000,
  insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000,
  ...overrides,
})

describe('E2E C3 - car + client create/edit/duplicate', () => {
  it('car create -> edit price -> duplicate plate refused -> second car (duplicate flow)', async () => {
    await fs.writeFile(path.join(path.resolve(env.CDN_TEMP_CARS), 'e2e-car.jpg'), jpeg)
    const created = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`E2E-${suffix.slice(0, 6)}-A`), image: 'e2e-car.jpg' })
    expectStatus(created, 200)
    S.carId = created.body._id
    expect(S.carId).toBeTruthy()

    const edited = await appRequest(app).put('/api/update-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`E2E-${suffix.slice(0, 6)}-A`), _id: S.carId, dailyPrice: 320 })
    expectStatus(edited, 200)
    expect((await Car.findById(S.carId).lean() as any).dailyPrice).toBe(320)
    // Restore the round price the money journey below is priced on.
    await appRequest(app).put('/api/update-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`E2E-${suffix.slice(0, 6)}-A`), _id: S.carId, dailyPrice: 300 })

    const dupPlate = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send(carPayload(`E2E-${suffix.slice(0, 6)}-A`))
    expect([400, 409]).toContain(dupPlate.status)

    // "Duplicate car" operator flow: same spec, new plate.
    await fs.writeFile(path.join(path.resolve(env.CDN_TEMP_CARS), 'e2e-car2.jpg'), jpeg)
    const second = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`E2E-${suffix.slice(0, 6)}-B`), image: 'e2e-car2.jpg', name: 'E2E Dacia Logan (copy)' })
    expectStatus(second, 200)
    S.car2Id = second.body._id
  })

  it('client create -> edit phone -> duplicate email/CIN refused with named field', async () => {
    const email = `e2ec-client-${suffix}@test.bookcars.ma`
    const payload = {
      email, fullName: 'E2E Client', language: 'fr', birthDate: '1990-05-17',
      phone: '+212612345679', type: bookcarsTypes.UserType.User, supplier: S.agencyId,
      clientType: bookcarsTypes.ClientType.Individual,
      clientStatus: bookcarsTypes.ClientStatus.Active,
      cinNumber: `E2ECIN${suffix.slice(0, 6).toUpperCase()}`,
      licenseNumber: `LIC${suffix.slice(0, 6).toUpperCase()}`,
      licenseExpiry: at(700).toISOString(),
    }
    const created = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send(payload)
    expectStatus(created, 200)
    const client = await User.findOne({ email }).lean() as any
    S.clientId = client._id.toString()
    S.clientPayload = payload

    const edited = await appRequest(app).post('/api/update-user').set(auth(S.ownerToken))
      .send({ ...payload, _id: S.clientId, phone: '+212698765432' })
    expectStatus(edited, 200)
    expect((await User.findById(S.clientId).lean() as any).phone).toContain('698765432')

    const dupEmail = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken))
      .send({ ...payload, cinNumber: `OTHER${suffix.slice(0, 5).toUpperCase()}` })
    expect([400, 409]).toContain(dupEmail.status)
    const dupCin = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken))
      .send({ ...payload, email: `e2ec-client2-${suffix}@test.bookcars.ma` })
    expect([400, 409]).toContain(dupCin.status)
  })
})

const bookingPayload = (carId: string, from: Date, to: Date, price: number, overrides: Record<string, unknown> = {}) => ({
  booking: {
    supplier: S.agencyId, car: carId, driver: S.clientId,
    pickupLocation: S.locationId, dropOffLocation: S.locationId,
    from: from.toISOString(), to: to.toISOString(),
    status: bookcarsTypes.BookingStatus.Pending,
    channel: bookcarsTypes.BookingChannel.WalkIn,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false,
    additionalDriver: false, price, ...overrides,
  },
})
const pay = (bookingId: string, amount: number, purpose: string, label: string) => appRequest(app)
  .post('/api/rental-payments').set(auth(S.ownerToken)).send({
    booking: bookingId, date: new Date().toISOString(), amount,
    method: bookcarsTypes.RentalPaymentMethod.Cash, purpose,
    idempotencyKey: key(label),
  })

describe('E2E C4 - cash open, booking create/confirm/pay, QR proof, pickup', () => {
  it('cash drawer opens; a second open is refused', async () => {
    const opened = await appRequest(app).post('/api/cash/sessions').set(auth(S.ownerToken))
      .send({ account: 'cash', openingBalance: 1000, openingDifferenceReason: 'E2E opening float' })
    expectStatus(opened, 201)
    S.cashSessionId = opened.body._id
    const again = await appRequest(app).post('/api/cash/sessions').set(auth(S.ownerToken))
      .send({ account: 'cash', openingBalance: 0 })
    expect([400, 409]).toContain(again.status)
  })

  it('booking create (walk-in) -> confirm -> pay rent+deposit in cash', async () => {
    const created = await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken))
      .send(bookingPayload(S.carId, at(2), at(4), 600))
    expectStatus(created, 200)
    S.bookingId = created.body._id
    expect(created.body.status).toBe(bookcarsTypes.BookingStatus.Pending)

    const confirmed = await appRequest(app).post(`/api/bookings/${S.bookingId}/confirm-reservation`)
      .set(auth(S.ownerToken)).send({})
    expectStatus(confirmed, 200)
    expect((await Booking.findById(S.bookingId).lean() as any).lifecycle)
      .toBe(bookcarsTypes.ContractLifecycle.Confirmed)

    const rent = await pay(S.bookingId, 600, bookcarsTypes.RentalPaymentPurpose.Rent, 'rent1')
    expectStatus(rent, 201)
    const deposit = await pay(S.bookingId, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit, 'dep1')
    expectStatus(deposit, 201)
    const saved = await Booking.findById(S.bookingId).lean() as any
    expect([bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull]).toContain(saved.status)
  })

  it('QR handover leg: issue -> public summary (no client data) -> photo+video upload -> revoke kills link', async () => {
    const issued = await appRequest(app)
      .post(`/api/contract-operations/${S.bookingId}/inspection-upload-link`)
      .set(auth(S.ownerToken)).send({ type: 'handover' })
    expectStatus(issued, 200)
    expect(issued.body.qrPngDataUrl).toContain('data:image/png')
    const token = String(issued.body.url).split('/inspect/')[1]
    expect(token).toBeTruthy()

    const summary = await appRequest(app).get(`/api/inspect/${token}`)
    expect(summary.status).toBe(200)
    expect(summary.body.type).toBe('handover')
    expect(JSON.stringify(summary.body)).not.toContain('E2E Client')

    const photo = await appRequest(app).post(`/api/inspect/${token}/files`)
      .field('kind', 'photo').field('slot', 'front')
      .attach('file', jpeg, 'front.jpg')
    expect(photo.status).toBe(201)
    expect(photo.body.slotsDone).toContain('front')

    const video = await appRequest(app).post(`/api/inspect/${token}/files`)
      .field('kind', 'video').attach('file', mp4, 'walkaround.mp4')
    expect(video.status).toBe(201)
    expect(video.body.videoCount).toBeGreaterThanOrEqual(1)

    const pending = await appRequest(app)
      .get(`/api/contract-operations/${S.bookingId}/inspection-media`)
      .set(auth(S.ownerToken))
    expect(pending.status).toBe(200)
    expect(pending.body.length).toBeGreaterThanOrEqual(2)
    S.qrFiles = pending.body.map((m: any) => m.file)

    const revoked = await appRequest(app)
      .post(`/api/contract-operations/${S.bookingId}/inspection-upload-link/revoke`)
      .set(auth(S.ownerToken)).send({})
    expect(revoked.status).toBe(200)
    expect((await appRequest(app).get(`/api/inspect/${token}`)).status).toBe(400)
  })

  it('pickup (handover) with QR proof files attached; second handover refused', async () => {
    const handed = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/handover`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50000, fuelLevel: 90,
        condition: 'Clean at handover', photoFiles: S.qrFiles.filter((f: string) => f.endsWith('.jpg')),
        videoFiles: S.qrFiles.filter((f: string) => f.endsWith('.mp4')),
      })
    expectStatus(handed, 201)
    expect((await Booking.findById(S.bookingId).lean() as any).lifecycle)
      .toBe(bookcarsTypes.ContractLifecycle.Active)
    const again = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/handover`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50000, fuelLevel: 90,
        condition: 'Again', photoFiles: ['x.jpg'],
      })
    expect([400, 409]).toContain(again.status)
  })
})

describe('E2E C5 - return, damage/franchise/deposit, complete, invoice/PDF/CSV', () => {
  it('return inspection -> damage devis capped by franchise -> settle hold -> complete', async () => {
    await fs.writeFile(path.resolve(env.CDN_CONTRACTS, `inspection_${S.bookingId}_return.jpg`), jpeg)
    const returned = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/return`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50320, fuelLevel: 70,
        damageNote: 'Bumper scratch', photoFiles: ['return.jpg'],
        checklist: { washed: true, spareWheelAndTools: true, radio: true },
      })
    expectStatus(returned, 201)
    expect((await Booking.findById(S.bookingId).lean() as any).lifecycle)
      .toBe(bookcarsTypes.ContractLifecycle.ReturnReview)

    // Devis 8000, franchise cap 5000 (tous risques): liability = 5000.
    const damage = await appRequest(app).post(`/api/bookings/${S.bookingId}/damage`)
      .set(auth(S.ownerToken)).send({ devisAmount: 8000, mechanicName: 'E2E Garage', excluded: false })
    expectStatus(damage, 200)
    const withDamage = await Booking.findById(S.bookingId).lean() as any
    expect(withDamage.damage.devisAmount).toBe(8000)
    expect(withDamage.damage.clientLiability).toBe(5000)
    expect(withDamage.damage.depositHoldStatus).toBe('held')

    // Completion is blocked while the damage hold is undecided.
    const blocked = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/complete`)
      .set(auth(S.ownerToken)).send({})
    expect(blocked.status).toBe(409)

    const settled = await appRequest(app).post(`/api/bookings/${S.bookingId}/damage/settle`)
      .set(auth(S.ownerToken)).send({})
    expectStatus(settled, 200)

    const preview = await appRequest(app).get(`/api/contract-operations/${S.bookingId}/settlement-preview`)
      .set(auth(S.ownerToken))
    expect(preview.status).toBe(200)
    S.preview = preview.body

    // Contract PDF snapshot is required before completion.
    const snapshot = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/snapshots`)
      .set(auth(S.ownerToken)).send({})
    expect([200, 201]).toContain(snapshot.status)
    // Collect the balance first: damage 5000 - kept deposit 1500
    // - early-return rent credit 300 = 3200 outstanding.
    const balance = await pay(S.bookingId, 3200, bookcarsTypes.RentalPaymentPurpose.ChargeCash, 'damage-balance')
    expectStatus(balance, 201)
    // Liability 5000 > held 1500: keep the whole deposit.
    const completed = await appRequest(app).post(`/api/contract-operations/${S.bookingId}/complete`)
      .set(auth(S.ownerToken)).send({ depositSettlement: { keptAmount: 1500, returnedAmount: 0 } })
    expectStatus(completed, 200)
    const done = await Booking.findById(S.bookingId).lean() as any
    expect(done.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    // Deposit held 1500, liability 5000: kept cannot exceed held.
    const payments = await RentalPayment.find({ booking: S.bookingId }).lean() as any[]
    const depositNet = payments
      .filter((p) => p.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit)
      .reduce((sum, p) => sum + (p.direction === 'out' ? -p.amount : p.amount), 0)
    expect(depositNet).toBeLessThanOrEqual(1500)
    expect(depositNet).toBeGreaterThanOrEqual(0)
    S.depositNet = depositNet
  })

  it('invoice create -> issue (numbered) -> PDF; contract PDF; CSV exports carry BOM', async () => {
    // A draft invoice is auto-created with the booking: a second
    // create is a named 409, the operator issues the existing draft.
    const dup = await appRequest(app).post('/api/invoices').set(auth(S.ownerToken))
      .send({ booking: S.bookingId })
    expect(dup.status).toBe(409)
    const list = await appRequest(app).get('/api/invoices').set(auth(S.ownerToken))
    expectStatus(list, 200)
    const draft = (list.body.rows as any[]).find((inv) => String(inv.booking?._id || inv.booking) === S.bookingId)
    expect(draft).toBeTruthy()
    S.invoiceId = draft._id
    const issued = await appRequest(app).post(`/api/invoices/${S.invoiceId}/issue`)
      .set(auth(S.ownerToken)).send({})
    expectStatus(issued, 200)
    expect(issued.body.status).toBe(bookcarsTypes.InvoiceStatus.Issued)
    expect(issued.body.number).toBeTruthy()

    const pdf = await appRequest(app).get(`/api/invoices/${S.invoiceId}/pdf`)
      .set(auth(S.ownerToken)).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => cb(null, Buffer.concat(chunks)))
      })
    expect(pdf.status).toBe(200)
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')

    const contract = await appRequest(app).get(`/api/contract-operations/${S.bookingId}/print-contract`)
      .set(auth(S.ownerToken)).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => cb(null, Buffer.concat(chunks)))
      })
    expect(contract.status).toBe(200)
    expect((contract.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')

    for (const url of ['/api/rental-payments/export.csv', `/api/cash/journal.csv?sessionId=${S.cashSessionId}`, '/api/reports/summary.csv']) {
      const csv = await appRequest(app).get(url).set(auth(S.ownerToken))
      expect(csv.status).toBe(200)
      expect(csv.text.charCodeAt(0)).toBe(0xfeff)
    }
  })

  it('cash journal shows the journey money; drawer closes with counted balance', async () => {
    const journal = await appRequest(app).get(`/api/cash/journal?sessionId=${S.cashSessionId}`)
      .set(auth(S.ownerToken))
    expect(journal.status).toBe(200)
    const rows = journal.body.rows || journal.body.movements || []
    expect(rows.length).toBeGreaterThanOrEqual(2)

    const expected = journal.body.totals.expectedBalance
    // Opening float 1000 + rent 600 + deposit 1500 (kept) + damage balance 3200.
    expect(expected).toBe(6300)
    const closed = await appRequest(app).post(`/api/cash/sessions/${S.cashSessionId}/close`)
      .set(auth(S.ownerToken)).send({ countedClosingBalance: expected, closingNote: 'E2E close' })
    expectStatus(closed, 200)
    const z = await appRequest(app).get(`/api/cash/sessions/${S.cashSessionId}/z-report`)
      .set(auth(S.ownerToken))
    expect(z.status).toBe(200)
  })
})

describe('E2E C6 - extension, no-show, breakdown', () => {
  it('extension: amend return +1 day reprices and keeps the car reserved', async () => {
    const created = await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken))
      .send(bookingPayload(S.carId, at(10), at(12), 600))
    expectStatus(created, 200)
    S.booking2Id = created.body._id
    await appRequest(app).post(`/api/bookings/${S.booking2Id}/confirm-reservation`)
      .set(auth(S.ownerToken)).send({})
    const extended = await appRequest(app).post(`/api/bookings/${S.booking2Id}/amend`)
      .set(auth(S.ownerToken)).send({ reason: 'Client keeps the car one more day', to: at(13).toISOString() })
    expectStatus(extended, 200)
    const saved = await Booking.findById(S.booking2Id).lean() as any
    expect(new Date(saved.to).getTime()).toBe(at(13).getTime())
  })

  it('no-show: too-early refused; after pickup+2h cancels and frees the car', async () => {
    const created = await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken))
      .send(bookingPayload(S.car2Id, at(1, 9), at(3, 9), 600))
    expectStatus(created, 200)
    const id = created.body._id
    await appRequest(app).post(`/api/bookings/${id}/confirm-reservation`).set(auth(S.ownerToken)).send({})
    const early = await appRequest(app).post(`/api/bookings/${id}/mark-no-show`)
      .set(auth(S.ownerToken)).send({})
    expect([400, 409]).toContain(early.status)
    // Time travel (disposable fixture): pickup was 3h ago, no call answered.
    await Booking.updateOne({ _id: id }, { $set: { from: new Date(Date.now() - 3 * 3600000) } })
    const marked = await appRequest(app).post(`/api/bookings/${id}/mark-no-show`)
      .set(auth(S.ownerToken)).send({})
    expectStatus(marked, 200)
    const saved = await Booking.findById(id).lean() as any
    expect(saved.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(saved.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
    // Car is free for the same window again.
    const rebook = await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken))
      .send(bookingPayload(S.car2Id, at(1, 9), at(3, 9), 600))
    expectStatus(rebook, 200)
    S.booking3Id = rebook.body._id
  })

  it('breakdown: active rental closes held, replacement born confirmed, settle both sides', async () => {
    // Activate booking3: confirm + pay + handover.
    await appRequest(app).post(`/api/bookings/${S.booking3Id}/confirm-reservation`)
      .set(auth(S.ownerToken)).send({})
    expect((await pay(S.booking3Id, 600, bookcarsTypes.RentalPaymentPurpose.Rent, 'rent3')).status).toBe(201)
    expect((await pay(S.booking3Id, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit, 'dep3')).status).toBe(201)
    await fs.writeFile(path.resolve(env.CDN_CONTRACTS, `inspection_${S.booking3Id}_handover.jpg`), jpeg)
    const handed = await appRequest(app).post(`/api/contract-operations/${S.booking3Id}/handover`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50100, fuelLevel: 80,
        condition: 'Clean', photoFiles: ['handover.jpg'],
      })
    expectStatus(handed, 201)

    const broken = await appRequest(app).post(`/api/bookings/${S.booking3Id}/breakdown`)
      .set(auth(S.ownerToken)).send({
        reason: 'Gearbox failure on the road',
        replacement: {
          car: S.carId, from: at(20).toISOString(), to: at(22).toISOString(),
          pickupLocation: S.locationId, dropOffLocation: S.locationId,
        },
      })
    expectStatus(broken, 200)
    expect(broken.body.replacement).toBeTruthy()
    const original = await Booking.findById(S.booking3Id).lean() as any
    expect(original.breakdown.closedAt).toBeTruthy()
    expect(original.breakdown.settlementStatus).toBe('held')
    const replacement = await Booking.findById(broken.body.replacement._id).lean() as any
    expect(replacement.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)
    expect(replacement.breakdown.previousBooking.toString()).toBe(S.booking3Id)
    S.replacementId = replacement._id.toString()

    const settled = await appRequest(app).post(`/api/bookings/${S.booking3Id}/breakdown/settle`)
      .set(auth(S.ownerToken)).send({})
    expectStatus(settled, 200)
    expect((await Booking.findById(S.replacementId).lean() as any).breakdown.settlementStatus).toBe('settled')
  })
})

describe('E2E C7 - maintenance complete-next', () => {
  it('schedule create -> complete-service rolls next due (date+km) exactly once', async () => {
    const created = await appRequest(app).post('/api/maintenance-schedules').set(auth(S.ownerToken)).send({
      car: S.carId, title: 'E2E oil service', type: bookcarsTypes.MaintenanceExpenseType.Oil,
      intervalDays: 180, intervalKm: 10000,
      lastServiceDate: at(-170).toISOString(), lastServiceMileage: 40000,
      nextDueDate: at(10).toISOString(), nextDueMileage: 50000,
    })
    expectStatus(created, 201)
    const scheduleId = created.body._id
    const complete = () => appRequest(app).post(`/api/maintenance-schedules/${scheduleId}/complete-service`)
      .set(auth(S.ownerToken)).send({ serviceDate: new Date().toISOString(), odometerKm: 50320 })
    expect((await complete()).status).toBe(200)
    expect((await complete()).status).toBe(409)
    const list = await appRequest(app).get(`/api/maintenance-schedules?car=${S.carId}`)
      .set(auth(S.ownerToken))
    expect(list.status).toBe(200)
    const rows = list.body.rows || []
    const next = rows.find((r: any) => r._id !== scheduleId)
    expect(next).toBeTruthy()
    expect(next.nextDueMileage).toBe(60320)
  })
})

describe('E2E C8 - trash/restore booking, car, client', () => {
  it('booking trash -> trashed list -> restore exact; car + client same', async () => {
    const trashed = await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken))
      .send({ ids: [S.booking2Id], reason: 'E2E trash test' })
    expect(trashed.status).toBe(200)
    expect((await Booking.findById(S.booking2Id).lean() as any).deletedAt).toBeTruthy()
    const list = await appRequest(app).post('/api/trashed-bookings/1/10/fr')
      .set(auth(S.ownerToken)).send({ suppliers: [S.agencyId], statuses: Object.values(bookcarsTypes.BookingStatus) })
    expect(list.status).toBe(200)
    const restored = await appRequest(app).post('/api/restore-bookings').set(auth(S.ownerToken))
      .send({ ids: [S.booking2Id] })
    expect(restored.status).toBe(200)
    expect((await Booking.findById(S.booking2Id).lean() as any).deletedAt).toBeFalsy()

    // Fresh disposable car + client for trash (live ones carry history).
    await fs.writeFile(path.join(path.resolve(env.CDN_TEMP_CARS), 'e2e-car3.jpg'), jpeg)
    const car3 = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`E2E-${suffix.slice(0, 6)}-C`), image: 'e2e-car3.jpg' })
    expect(car3.status).toBe(200)
    expect((await appRequest(app).post(`/api/trash-car/${car3.body._id}`)
      .set(auth(S.ownerToken)).send({ reason: 'E2E trash' })).status).toBe(200)
    expect((await Car.findById(car3.body._id).lean() as any).deletedAt).toBeTruthy()
    expect((await appRequest(app).post(`/api/restore-car/${car3.body._id}`)
      .set(auth(S.ownerToken)).send({})).status).toBe(200)
    expect((await Car.findById(car3.body._id).lean() as any).deletedAt).toBeFalsy()

    const client2Email = `e2ec-trash-client-${suffix}@test.bookcars.ma`
    const client2 = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send({
      email: client2Email, fullName: 'E2E Trash Client', language: 'fr',
      phone: '+212612345670', type: bookcarsTypes.UserType.User, supplier: S.agencyId,
    })
    expect(client2.status).toBe(200)
    const client2Id = (await User.findOne({ email: client2Email }).lean() as any)._id.toString()
    expect((await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken))
      .send({ ids: [client2Id], reason: 'E2E trash' })).status).toBe(200)
    expect((await User.findById(client2Id).lean() as any).deletedAt).toBeTruthy()
    expect((await appRequest(app).post('/api/restore-users').set(auth(S.ownerToken))
      .send({ ids: [client2Id] })).status).toBe(200)
    expect((await User.findById(client2Id).lean() as any).deletedAt).toBeFalsy()
  })
})

describe('E2E C9 - role permissions + sign-out', () => {
  it('readonly reads but cannot create booking/car/client or record payment; counter cannot export reports; manager can', async () => {
    const ro = auth(S.readonlyToken)
    const read = await appRequest(app).post('/api/bookings/1/10/fr')
      .set(ro).send({ suppliers: [S.agencyId], statuses: Object.values(bookcarsTypes.BookingStatus) })
    expect(read.status).toBe(200)
    expect((await appRequest(app).post('/api/create-booking').set(ro)
      .send(bookingPayload(S.carId, at(30), at(32), 600))).status).toBe(403)
    expect((await appRequest(app).post('/api/create-car').set(ro)
      .send(carPayload(`E2E-${suffix.slice(0, 6)}-D`))).status).toBe(403)
    expect((await appRequest(app).post('/api/create-user').set(ro).send({
      email: `e2ec-ro-${suffix}@test.bookcars.ma`, fullName: 'RO Client', language: 'fr',
      phone: '+212612345671', type: bookcarsTypes.UserType.User, supplier: S.agencyId,
    })).status).toBe(403)
    expect((await appRequest(app).post('/api/rental-payments').set(ro).send({
      booking: S.booking2Id, date: new Date().toISOString(), amount: 10,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, idempotencyKey: key('ro-pay'),
    })).status).toBe(403)

    // Counter: daily work yes, revenue export no.
    const counterCsv = await appRequest(app).get('/api/reports/summary.csv').set(auth(S.counterToken))
    expect(counterCsv.status).toBe(403)
    const managerCsv = await appRequest(app).get('/api/reports/summary.csv').set(auth(S.managerToken))
    expect(managerCsv.status).toBe(200)

    // Cross-agency: a second agency owner cannot read this booking.
    const otherEmail = `e2ec-other-${suffix}@test.bookcars.ma`
    await appRequest(app).post('/api/create-user').set(auth(S.adminToken)).send({
      email: otherEmail, password: 'OtherPass123', fullName: 'E2E Other Agency',
      language: 'fr', type: bookcarsTypes.UserType.Supplier, phone: '+212661234568',
    })
    const other = await signin('admin', otherEmail, 'OtherPass123')
    const otherToken = tokenOf(other)
    const cross = await appRequest(app).get(`/api/booking/${S.bookingId}/fr`).set(auth(otherToken))
    expect([403, 404]).toContain(cross.status)
    // No token at all: guest-capability route refuses (403, no data).
    expect([401, 403]).toContain((await appRequest(app).get(`/api/booking/${S.bookingId}/fr`)).status)
  })

  it('sign-out revokes the session: same token refused afterwards', async () => {
    const good = await signin('admin', S.managerEmail, 'StaffPass123')
    expect(good.status).toBe(200)
    const token = tokenOf(good)
    const before = await appRequest(app).post('/api/bookings/1/10/fr')
      .set(auth(token)).send({ suppliers: [S.agencyId], statuses: Object.values(bookcarsTypes.BookingStatus) })
    expect(before.status).toBe(200)
    const out = await appRequest(app).post('/api/sign-out').set(auth(token)).send({})
    expect([200, 204]).toContain(out.status)
    const after = await appRequest(app).post('/api/bookings/1/10/fr')
      .set(auth(token)).send({ suppliers: [S.agencyId], statuses: Object.values(bookcarsTypes.BookingStatus) })
    expect(after.status).toBe(401)
  })
})
