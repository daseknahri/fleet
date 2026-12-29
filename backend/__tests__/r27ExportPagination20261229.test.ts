import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Approval from '../src/models/Approval'
import RentalPayment from '../src/models/RentalPayment'
import AgencyMembership from '../src/models/AgencyMembership'

// GA R27 lane A - residual #4 unbounded approvals list + payments
// CSV export.
//  - GET /api/approvals is always one bounded server page
//    ({rows,total,page,size,pendingTotal}), pending first, with
//    status / subjectType / supplier filters in the query and
//    enrichment on the page only. Requester scoping and role
//    permissions are unchanged: a requester sees only their own
//    rows, a mechanic is refused, a foreign agency selector never
//    widens a staff caller's scope.
//  - GET /api/rental-payments/export.csv streams via an
//    aggregation cursor with no row cap (accountant completeness
//    past the 500-row batch), byte-identical header / columns /
//    escaping / BOM / CRLF, trashed universe per mode, orphan and
//    legacy rows preserved.
// All fixtures synthetic, removed by exact ID / supplier in afterAll.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
}

let supplierA: any
let supplierB: any
let admin: any
let manager: any
let accountant: any
let mechanic: any
let bookingLive: any
let bookingTrashed: any
let orphanBookingId = new mongoose.Types.ObjectId()
let ownerToken = ''
let ownerBToken = ''
let adminToken = ''
let managerToken = ''
let accountantToken = ''
let mechanicToken = ''

const BULK_PAYMENTS = 1200
const TRASHED_DELETED_AT = new Date('2026-06-10T08:00:00.000Z')

const makeUser = async (label: string, type: bookcarsTypes.UserType, fullName?: string) => {
  const row = await new User({
    email: `ga-r27-${label}-${suffix}@test.bookcars.ma`,
    fullName: fullName || `GA R27 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  }).save()
  ids.users.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await new AgencyMembership({
    supplier: supplierA._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  }).save()
  ids.memberships.push(membership._id)
  return user
}

const get = (token: string, url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, token)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('agency-a', bookcarsTypes.UserType.Supplier)
  supplierB = await makeUser('agency-b', bookcarsTypes.UserType.Supplier)
  admin = await makeUser('admin', bookcarsTypes.UserType.Admin)
  manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  accountant = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  mechanic = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  ownerToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  ownerBToken = await authHelper.encryptJWT({ id: supplierB._id.toString() })
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
  managerToken = await authHelper.encryptJWT({ id: manager._id.toString() })
  accountantToken = await authHelper.encryptJWT({ id: accountant._id.toString() })
  mechanicToken = await authHelper.encryptJWT({ id: mechanic._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R27 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: 'R27 Car, "One"',
    licensePlate: '12345-A-6',
    supplier: supplierA._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 500,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1,
    cancellation: 0,
    amendments: 0,
    theftProtection: 0,
    collisionDamageWaiver: 0,
    fullInsurance: 0,
    additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    multimedia: [],
    rating: 5,
  } as any).save()
  ids.cars.push(car._id)
  // Formula-injection client name: the CSV cell must stay escaped
  // exactly as the pre-streaming export escaped it.
  const driver = await makeUser('driver', bookcarsTypes.UserType.User, '=R27 Formula, "Q"')
  const makeBooking = async (reference: string) => {
    const booking = await new Booking({
      supplier: supplierA._id,
      car: car._id,
      driver: driver._id,
      pickupLocation: location._id,
      dropOffLocation: location._id,
      from: new Date(Date.now() + 2 * 86400000),
      to: new Date(Date.now() + 4 * 86400000),
      status: bookcarsTypes.BookingStatus.Reserved,
      price: 20000,
      reference,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
    } as any).save()
    ids.bookings.push(booking._id)
    return booking
  }
  bookingLive = await makeBooking('R27-LIVE-1')
  bookingTrashed = await makeBooking('R27-TRASH-1')
  await Booking.updateOne({ _id: bookingTrashed._id }, { $set: { deletedAt: TRASHED_DELETED_AT } })

  // Approvals: agency A 15 pending (oldest) + 10 approved + 5
  // rejected (newest) - pending must still sort first. The
  // accountant filed 3 pending + 2 approved of them.
  const approvalDocs: any[] = []
  const pushApproval = (
    supplier: any,
    subject: string,
    subjectType: string,
    status: bookcarsTypes.ApprovalDecision,
    createdAt: Date,
    requestedBy: any,
  ) => {
    approvalDocs.push({
      supplier: supplier._id,
      subject,
      subjectType,
      amount: 12000,
      currency: 'MAD',
      status,
      requestedBy: requestedBy._id,
      createdAt,
      updatedAt: createdAt,
    })
  }
  const t0 = new Date('2026-02-01T00:00:00.000Z').getTime()
  for (let i = 1; i <= 10; i += 1) {
    pushApproval(supplierA, `r27-p-i-${i}`, 'invoice', bookcarsTypes.ApprovalDecision.Pending,
      new Date(t0 + i * 60000), i <= 3 ? accountant : manager)
  }
  for (let i = 1; i <= 5; i += 1) {
    pushApproval(supplierA, i === 5 ? bookingLive._id.toString() : `r27-p-b-${i}`, 'booking',
      bookcarsTypes.ApprovalDecision.Pending, new Date(t0 + (10 + i) * 60000), manager)
  }
  for (let i = 1; i <= 6; i += 1) {
    pushApproval(supplierA, `r27-a-i-${i}`, 'invoice', bookcarsTypes.ApprovalDecision.Approved,
      new Date(t0 + (100 + i) * 60000), i <= 2 ? accountant : manager)
  }
  for (let i = 1; i <= 4; i += 1) {
    pushApproval(supplierA, `r27-a-b-${i}`, 'booking', bookcarsTypes.ApprovalDecision.Approved,
      new Date(t0 + (106 + i) * 60000), manager)
  }
  for (let i = 1; i <= 3; i += 1) {
    pushApproval(supplierA, `r27-r-i-${i}`, 'invoice', bookcarsTypes.ApprovalDecision.Rejected,
      new Date(t0 + (200 + i) * 60000), manager)
  }
  for (let i = 1; i <= 2; i += 1) {
    pushApproval(supplierA, `r27-r-b-${i}`, 'booking', bookcarsTypes.ApprovalDecision.Rejected,
      new Date(t0 + (203 + i) * 60000), manager)
  }
  for (let i = 1; i <= 4; i += 1) {
    pushApproval(supplierB, `r27-b-p-${i}`, 'invoice', bookcarsTypes.ApprovalDecision.Pending,
      new Date(t0 + (300 + i) * 60000), supplierB)
  }
  await Approval.collection.insertMany(approvalDocs)

  // Payments: 1,200 bulk live rows (past the 500 cursor batch and
  // any page size) + trashed / orphan / reversed / legacy specials
  // + one foreign-agency row.
  const paymentDocs: any[] = []
  const bulkStart = new Date('2026-01-01T00:00:00.000Z').getTime()
  for (let i = 0; i < BULK_PAYMENTS; i += 1) {
    const date = new Date(bulkStart + i * 60000)
    paymentDocs.push({
      supplier: supplierA._id,
      booking: bookingLive._id,
      date,
      amount: 10,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      createdAt: date,
      updatedAt: date,
    })
  }
  const special = (over: Record<string, unknown>) => ({
    supplier: supplierA._id,
    booking: bookingLive._id,
    currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
    ...over,
  })
  paymentDocs.push(special({
    booking: bookingTrashed._id, amount: 777.77,
    date: new Date('2026-06-01T00:00:00.000Z'), createdAt: new Date('2026-06-01T00:00:00.000Z'),
  }))
  paymentDocs.push(special({
    booking: orphanBookingId, amount: 555.55,
    date: new Date('2026-06-02T00:00:00.000Z'), createdAt: new Date('2026-06-02T00:00:00.000Z'),
  }))
  paymentDocs.push(special({
    amount: 321.09, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    direction: bookcarsTypes.RentalPaymentDirection.Debit,
    status: bookcarsTypes.RentalPaymentStatus.Reversed,
    date: new Date('2026-06-03T00:00:00.000Z'), createdAt: new Date('2026-06-03T00:00:00.000Z'),
  }))
  // Legacy row: no purpose/status/direction stored.
  paymentDocs.push({
    supplier: supplierA._id, booking: bookingLive._id, amount: 444.44, currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash, source: bookcarsTypes.RentalPaymentSource.Manual,
    date: new Date('2025-12-31T00:00:00.000Z'), createdAt: new Date('2025-12-31T00:00:00.000Z'),
  })
  paymentDocs.push(special({
    supplier: supplierB._id, amount: 999.99,
    date: new Date('2026-06-04T00:00:00.000Z'), createdAt: new Date('2026-06-04T00:00:00.000Z'),
  }))
  await RentalPayment.collection.insertMany(paymentDocs)
})

afterAll(async () => {
  await Approval.deleteMany({ supplier: { $in: [supplierA._id, supplierB._id] } })
  await RentalPayment.deleteMany({ supplier: { $in: [supplierA._id, supplierB._id] } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R27 approvals list - server pagination, pending first', () => {
  it('default call is one bounded page: pending band first, newest inside the band', async () => {
    const res = await get(ownerToken, '/api/approvals')
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(30)
    expect(res.body.pendingTotal).toBe(15)
    expect(res.body.page).toBe(1)
    expect(res.body.size).toBe(50)
    expect(res.body.rows).toHaveLength(30)
    const statuses = res.body.rows.map((r: any) => r.status)
    expect(statuses.slice(0, 15).every((s: string) => s === 'pending')).toBe(true)
    expect(statuses.slice(15).every((s: string) => s !== 'pending')).toBe(true)
    // Newest pending first (booking subject = the live booking,
    // enriched with its reference label on the page).
    expect(res.body.rows[0].subject).toBe(bookingLive._id.toString())
    expect(res.body.rows[0].subjectLabel).toBe('R27-LIVE-1')
    expect(res.body.rows[0].requestedByName).toBeTruthy()
    const pendingCreated = res.body.rows.slice(0, 15).map((r: any) => new Date(r.createdAt).getTime())
    expect(pendingCreated).toEqual([...pendingCreated].sort((a, b) => b - a))
  })

  it('pages tile the whole queue with no overlap and a stable total', async () => {
    const seen = new Set<string>()
    const bandSizes: number[] = []
    for (let page = 1; page <= 3; page += 1) {
      const res = await get(ownerToken, `/api/approvals?page=${page}&size=10`)
      expect(res.status).toBe(200)
      expect(res.body.total).toBe(30)
      expect(res.body.pendingTotal).toBe(15)
      expect(res.body.rows).toHaveLength(10)
      bandSizes.push(res.body.rows.filter((r: any) => r.status === 'pending').length)
      for (const row of res.body.rows) {
        expect(seen.has(row._id)).toBe(false)
        seen.add(row._id)
      }
    }
    expect(seen.size).toBe(30)
    expect(bandSizes).toEqual([10, 5, 0])
    const past = await get(ownerToken, '/api/approvals?page=4&size=10')
    expect(past.body.rows).toHaveLength(0)
    expect(past.body.total).toBe(30)
  })

  it('status and subjectType filters run server-side; pendingTotal ignores the status filter', async () => {
    const approved = await get(ownerToken, '/api/approvals?status=approved&size=100')
    expect(approved.body.total).toBe(10)
    expect(approved.body.pendingTotal).toBe(15)
    expect(approved.body.rows.every((r: any) => r.status === 'approved')).toBe(true)
    const pendingBookings = await get(ownerToken, '/api/approvals?status=pending&subjectType=booking&size=100')
    expect(pendingBookings.body.total).toBe(5)
    expect(pendingBookings.body.pendingTotal).toBe(5)
    const invoices = await get(ownerToken, '/api/approvals?subjectType=invoice&size=100')
    expect(invoices.body.total).toBe(19)
    expect(invoices.body.pendingTotal).toBe(10)
  })

  it('invalid page/size/status/subjectType/agency filters are 400, never a silent clamp', async () => {
    for (const url of [
      '/api/approvals?page=0',
      '/api/approvals?size=101',
      '/api/approvals?size=abc',
      '/api/approvals?status=bogus',
      '/api/approvals?subjectType=bogus',
    ]) {
      const res = await get(ownerToken, url)
      expect(res.status).toBe(400)
    }
    const badAgency = await get(adminToken, '/api/approvals?supplier=not-an-id')
    expect(badAgency.status).toBe(400)
  })

  it('requester scoping and permissions are preserved under pagination', async () => {
    const own = await get(accountantToken, '/api/approvals?size=100')
    expect(own.status).toBe(200)
    expect(own.body.total).toBe(5)
    expect(own.body.pendingTotal).toBe(3)
    expect(own.body.rows.every((r: any) => String(r.requestedBy) === accountant._id.toString())).toBe(true)
    // Amounts stay visible to the requester on their own rows
    // (masking is permission-based; nothing was newly hidden).
    expect(own.body.rows.every((r: any) => r.amount === 12000)).toBe(true)

    const mechanicRes = await get(mechanicToken, '/api/approvals')
    expect(mechanicRes.status).toBe(403)

    const managerRes = await get(managerToken, '/api/approvals?size=100')
    expect(managerRes.body.total).toBe(30)

    const foreign = await get(ownerBToken, '/api/approvals?size=100')
    expect(foreign.body.total).toBe(4)
    expect(foreign.body.rows.every((r: any) => String(r.supplier) === supplierB._id.toString())).toBe(true)

    // A staff caller naming a foreign agency never widens scope:
    // the agency middleware refuses the foreign selector outright.
    const staffForeignSelector = await get(managerToken, `/api/approvals?size=100&supplier=${supplierB._id.toString()}`)
    expect(staffForeignSelector.status).toBe(403)
    expect(staffForeignSelector.body.rows).toBeUndefined()
  })

  it('platform admin: agency selector filters server-side, no selector is platform-wide', async () => {
    const a = await get(adminToken, `/api/approvals?size=100&supplier=${supplierA._id.toString()}`)
    expect(a.body.total).toBe(30)
    expect(a.body.pendingTotal).toBe(15)
    const b = await get(adminToken, `/api/approvals?size=100&supplier=${supplierB._id.toString()}`)
    expect(b.body.total).toBe(4)
    expect(b.body.pendingTotal).toBe(4)
    const all = await get(adminToken, '/api/approvals?size=100')
    expect(all.body.total).toBe(34)
    expect(all.body.pendingTotal).toBe(19)
  })
})

describe('R27 payments CSV - streamed, complete, byte-identical shape', () => {
  const HEADER = 'date,bookingReference,clientName,car,purpose,status,direction,amount,currency,bookingTrashed,bookingDeletedAt'
  const linesOf = (text: string) => text.split('\r\n')

  it('default export: every live row past the batch, exact header/BOM/CRLF/escaping/order', async () => {
    const res = await get(ownerToken, '/api/rental-payments/export.csv')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.headers['content-disposition']).toContain('gestion-auto-payments.csv')
    const text = res.text as string
    expect(text.startsWith(`\uFEFF${HEADER}\r\n`)).toBe(true)
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
    const lines = linesOf(text)
    // header + 1200 bulk + orphan + reversed + legacy + trailing ''
    expect(lines).toHaveLength(1 + BULK_PAYMENTS + 3 + 1)
    expect(lines[lines.length - 1]).toBe('')
    // Newest first: the reversed deposit, fully escaped cells.
    expect(lines[1]).toBe(
      '"2026-06-03T00:00:00.000Z","R27-LIVE-1","\'=R27 Formula, ""Q""",'
      + '"R27 Car, ""One"" (12345-A-6)","deposit","reversed","debit","321.09","MAD","false",""',
    )
    // Orphan payment: booking id is the reference fallback.
    expect(lines[2]).toContain(`"${orphanBookingId.toString()}"`)
    expect(lines[2]).toContain('"555.55"')
    // Bulk completeness: first and last bulk dates both present,
    // exactly BULK_PAYMENTS bulk-amount rows.
    expect(text).toContain('"2026-01-01T00:00:00.000Z"')
    expect(lines.filter((l) => l.includes('"10.00"'))).toHaveLength(BULK_PAYMENTS)
    // Legacy row last (oldest): purpose falls back to rent,
    // status/direction stay empty, exactly as before streaming.
    expect(lines[lines.length - 2]).toContain('"2025-12-31T00:00:00.000Z"')
    expect(lines[lines.length - 2]).toContain('"444.44"')
    expect(lines[lines.length - 2]).toContain('"rent","",""')
    // Trashed and foreign rows are not in the default universe.
    expect(text).not.toContain('777.77')
    expect(text).not.toContain('999.99')
    expect(text).not.toContain('R27-TRASH-1')
  })

  it('trashed=only exports exactly the trashed rows, labelled; include carries both universes', async () => {
    const only = await get(ownerToken, '/api/rental-payments/export.csv?trashed=only')
    expect(only.status).toBe(200)
    const onlyLines = linesOf(only.text as string)
    expect(onlyLines).toHaveLength(3)
    expect(onlyLines[1]).toContain('"R27-TRASH-1"')
    expect(onlyLines[1]).toContain('"777.77"')
    expect(onlyLines[1]).toContain('"true"')
    expect(onlyLines[1]).toContain(`"${TRASHED_DELETED_AT.toISOString()}"`)

    const include = await get(ownerToken, '/api/rental-payments/export.csv?trashed=include')
    const includeLines = linesOf(include.text as string)
    expect(includeLines).toHaveLength(1 + BULK_PAYMENTS + 4 + 1)
    expect(include.text).toContain('777.77')
    expect(include.text).not.toContain('999.99')
  })

  it('status/purpose/date filters still narrow the stream; invalid filters 400 before any CSV', async () => {
    const reversed = await get(ownerToken, '/api/rental-payments/export.csv?status=reversed')
    expect(linesOf(reversed.text as string)).toHaveLength(3)
    expect(reversed.text).toContain('321.09')
    const deposits = await get(ownerToken, '/api/rental-payments/export.csv?purpose=deposit')
    expect(linesOf(deposits.text as string)).toHaveLength(3)
    const window = await get(ownerToken, '/api/rental-payments/export.csv?from=2026-06-02&to=2026-06-02')
    expect(window.text).toContain('555.55')
    expect(window.text).not.toContain('321.09')
    for (const url of [
      '/api/rental-payments/export.csv?status=bogus',
      '/api/rental-payments/export.csv?purpose=bogus',
      '/api/rental-payments/export.csv?trashed=bogus',
      '/api/rental-payments/export.csv?from=not-a-date',
    ]) {
      const res = await get(ownerToken, url)
      expect(res.status).toBe(400)
      expect(res.text).not.toContain(HEADER)
    }
  })

  it('permissions/masking preserved: accountant exports unmasked, mechanic is refused', async () => {
    const accountantRes = await get(accountantToken, '/api/rental-payments/export.csv?status=reversed')
    expect(accountantRes.status).toBe(200)
    expect(accountantRes.text).toContain('"321.09"')
    const mechanicRes = await get(mechanicToken, '/api/rental-payments/export.csv')
    expect(mechanicRes.status).toBe(403)
    expect(mechanicRes.text).not.toContain('321.09')
  })

  it('platform admin export is platform-wide, as before', async () => {
    const res = await get(adminToken, '/api/rental-payments/export.csv?from=2026-06-04&to=2026-06-04')
    expect(res.status).toBe(200)
    expect(res.text).toContain('999.99')
  })

  it('source pin: the export streams via cursor and never builds the whole document', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src', 'controllers', 'rentalPaymentController.ts'),
      'utf8',
    )
    const section = source.slice(source.indexOf('export const exportPaymentsCsv'))
    expect(section).toContain('.cursor({ batchSize: 500 })')
    expect(section).not.toContain('csvDocument(')
    expect(section).not.toContain('.lean()')
    expect(section).not.toContain('lines.map')
  })
})
