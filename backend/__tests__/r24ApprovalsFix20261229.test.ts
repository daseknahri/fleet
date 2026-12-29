import 'dotenv/config'
import { jest } from '@jest/globals'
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
import ContractCharge from '../src/models/ContractCharge'
import AgencyMembership from '../src/models/AgencyMembership'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import { mirrorApprovalDecision, produceApprovalRequest } from '../src/utils/approvalProducer'
import { createInAppNotification, resolveOwnerManagerRecipients, resolveReminderRecipients } from '../src/utils/reminderNotify'

// GA R24 lane A - approvals P0/P1 fixes (gap-hunt #1, #4, #6, #9):
//  #1 approval notifications (amount + reason) resolve Owner+Manager
//     only; mechanic/counter/accountant/read-only/suspended staff get
//     nothing, while the reminder fan-out keeps all active staff.
//  #4 decide settles the domain record before notifying; a settle
//     failure reverts the claim to Pending with an honest 500 and the
//     retry succeeds; a pre-fix diverged row (decided, charge still
//     Pending) recovers on a same-decision retry instead of 404ing.
//  #6 the idempotent producer refreshes a stale pending amount/reason
//     and re-notifies deciders on amount change; an unchanged
//     re-produce stays silent. mirrorApprovalDecision is an atomic
//     conditional claim - concurrent mirrors, exactly one wins.
//  #9 the notification counter is one atomic $inc upsert: 20 parallel
//     first notifications count 20 and none throws.
// All fixtures synthetic, removed by exact ID in afterAll.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  charges: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let manager: any
let mechanic: any
let counter: any
let accountant: any
let readOnly: any
let suspendedManager: any
let ownerToken = ''
let managerToken = ''
let booking: any

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `ga-r24-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R24 ${label}`,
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

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole, status = bookcarsTypes.AgencyMembershipStatus.Active) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await new AgencyMembership({
    supplier: supplier._id,
    user: user._id,
    role,
    status,
  }).save()
  ids.memberships.push(membership._id)
  return user
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  mechanic = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  counter = await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  accountant = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  readOnly = await makeStaff('readonly', bookcarsTypes.AgencyRole.ReadOnly)
  suspendedManager = await makeStaff('suspended-manager', bookcarsTypes.AgencyRole.Manager, bookcarsTypes.AgencyMembershipStatus.Suspended)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  managerToken = await authHelper.encryptJWT({ id: manager._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R24 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: `GA R24 Car ${suffix}`,
    supplier: supplier._id,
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
  }).save()
  ids.cars.push(car._id)
  const driver = await makeUser('driver', bookcarsTypes.UserType.User)
  booking = await new Booking({
    supplier: supplier._id,
    car: car._id,
    driver: driver._id,
    pickupLocation: location._id,
    dropOffLocation: location._id,
    from: new Date(Date.now() + 2 * 86400000),
    to: new Date(Date.now() + 4 * 86400000),
    status: bookcarsTypes.BookingStatus.Reserved,
    price: 20000,
    cancellation: false,
    amendments: false,
    theftProtection: false,
    collisionDamageWaiver: false,
    fullInsurance: false,
    additionalDriver: false,
  }).save()
  ids.bookings.push(booking._id)
})

afterAll(async () => {
  await Approval.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ _id: { $in: ids.charges } })
  await Notification.deleteMany({ user: { $in: ids.users } })
  await NotificationCounter.deleteMany({ user: { $in: ids.users } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

const approvalNotes = async (approvalId: string) => Notification.find({ subjectType: 'approval', subjectId: approvalId }).lean()

describe('R24 #1 - approval recipients are Owner+Manager only', () => {
  it('role matrix: produce notifies owner+manager; mechanic/counter/accountant/read-only/suspended get nothing', async () => {
    const subject = new mongoose.Types.ObjectId().toString()
    const created = await produceApprovalRequest({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      amount: 12000,
      currency: 'MAD',
      requestedBy: counter._id,
      reason: 'R24 role matrix',
    })
    const notes = await approvalNotes(created._id.toString())
    const recipients = notes.map((n) => n.user.toString()).sort()
    expect(recipients).toEqual([manager._id.toString(), supplier._id.toString()].sort())
    for (const excluded of [mechanic, counter, accountant, readOnly, suspendedManager]) {
      expect(recipients).not.toContain(excluded._id.toString())
    }
    expect(notes[0].message).toContain('12,000.00 MAD')
  })

  it('resolver split: owner/manager resolution excludes other roles; reminder fan-out keeps all active staff', async () => {
    const deciders = (await resolveOwnerManagerRecipients(supplier._id.toString())).map((u) => u._id.toString())
    expect(deciders.sort()).toEqual([manager._id.toString(), supplier._id.toString()].sort())

    const reminderAudience = (await resolveReminderRecipients(supplier._id.toString())).map((u) => u._id.toString())
    for (const included of [supplier, manager, mechanic, counter, accountant, readOnly]) {
      expect(reminderAudience).toContain(included._id.toString())
    }
    expect(reminderAudience).not.toContain(suspendedManager._id.toString())
  })
})

describe('R24 #6 - producer refreshes stale pending amounts; mirror is atomic', () => {
  it('produce 5,000 then 12,000 for the same subject: queue shows 12,000, deciders re-notified; unchanged re-produce silent', async () => {
    const subject = new mongoose.Types.ObjectId().toString()
    const first = await produceApprovalRequest({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      amount: 5000,
      currency: 'MAD',
      requestedBy: supplier._id,
      reason: 'R24 stale first',
    })
    expect((await approvalNotes(first._id.toString())).length).toBe(2)

    const grown = await produceApprovalRequest({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      amount: 12000,
      currency: 'MAD',
      requestedBy: supplier._id,
      reason: 'R24 stale grown',
    })
    expect(grown._id.toString()).toBe(first._id.toString())
    const stored = await Approval.findById(first._id).lean()
    expect(stored?.amount).toBe(12000)
    expect(stored?.reason).toBe('R24 stale grown')
    expect(stored?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    const notesAfterGrow = await approvalNotes(first._id.toString())
    expect(notesAfterGrow.length).toBe(4)
    expect(notesAfterGrow.some((n) => n.message.includes('12,000.00 MAD'))).toBe(true)

    const again = await produceApprovalRequest({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      amount: 12000,
      currency: 'MAD',
      requestedBy: supplier._id,
      reason: 'R24 stale grown',
    })
    expect(again._id.toString()).toBe(first._id.toString())
    expect((await approvalNotes(first._id.toString())).length).toBe(4)
  })

  it('concurrent mirrors: exactly one wins; a mirror after a queue decision cannot overwrite it', async () => {
    const subject = new mongoose.Types.ObjectId().toString()
    const created = await produceApprovalRequest({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      amount: 11000,
      currency: 'MAD',
      requestedBy: supplier._id,
      reason: 'R24 mirror race',
    })
    const [a, b] = await Promise.all([
      mirrorApprovalDecision({
        supplier: supplier._id,
        subjectType: 'booking',
        subject,
        status: bookcarsTypes.ApprovalDecision.Approved,
        decidedBy: manager._id,
        reason: 'mirror A',
      }),
      mirrorApprovalDecision({
        supplier: supplier._id,
        subjectType: 'booking',
        subject,
        status: bookcarsTypes.ApprovalDecision.Rejected,
        decidedBy: supplier._id,
        reason: 'mirror B',
      }),
    ])
    const winners = [a, b].filter(Boolean)
    expect(winners.length).toBe(1)
    const stored = await Approval.findById(created._id).lean()
    expect(stored?.status).toBe(winners[0]!.status)
    expect(stored?.decisionReason).toBe(winners[0]!.decisionReason)

    const late = await mirrorApprovalDecision({
      supplier: supplier._id,
      subjectType: 'booking',
      subject,
      status: stored?.status === bookcarsTypes.ApprovalDecision.Approved
        ? bookcarsTypes.ApprovalDecision.Rejected
        : bookcarsTypes.ApprovalDecision.Approved,
      decidedBy: manager._id,
      reason: 'late mirror',
    })
    expect(late).toBeNull()
    const after = await Approval.findById(created._id).lean()
    expect(after?.status).toBe(stored?.status)
  })
})

describe('R24 #4 - decide settle failure is recoverable, never divergent', () => {
  const makeChargeApproval = async (label: string) => {
    const charge = await appRequest(app).post(`/api/contract-operations/${booking._id}/charges`).set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: `R24 ${label}`, amount: 11000, currency: 'MAD' })
    expect(charge.status).toBe(201)
    ids.charges.push(charge.body._id)
    const approval = await Approval.findOne({ subject: charge.body._id, subjectType: 'contract-charge' }).lean()
    expect(approval?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    return { chargeId: charge.body._id as string, approvalId: approval!._id.toString() }
  }

  it('charge settle throws: 500, approval back to Pending, charge Pending, requester not told; retry succeeds end to end', async () => {
    const { chargeId, approvalId } = await makeChargeApproval('settle failure')
    const notesBefore = (await approvalNotes(approvalId)).length

    const spy = jest.spyOn(ContractCharge, 'findOneAndUpdate').mockRejectedValueOnce(new Error('R24 injected settle failure'))
    try {
      const failed = await appRequest(app).post(`/api/approvals/${approvalId}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
        .send({ decision: 'approved', reason: 'R24 settle retry' })
      expect(failed.status).toBe(500)
    } finally {
      spy.mockRestore()
    }

    const approvalAfterFail = await Approval.findById(approvalId).lean()
    expect(approvalAfterFail?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(approvalAfterFail?.decidedBy).toBeUndefined()
    const chargeAfterFail = await ContractCharge.findById(chargeId).lean()
    expect(chargeAfterFail?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    // Nobody was told "approved" for a decision that did not land.
    expect((await approvalNotes(approvalId)).length).toBe(notesBefore)

    const retried = await appRequest(app).post(`/api/approvals/${approvalId}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R24 settle retry' })
    expect(retried.status).toBe(200)
    const approvalAfterRetry = await Approval.findById(approvalId).lean()
    expect(approvalAfterRetry?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    const chargeAfterRetry = await ContractCharge.findById(chargeId).lean()
    expect(chargeAfterRetry?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    expect(chargeAfterRetry?.decisionNote).toBe('R24 settle retry')
  })

  it('pre-fix divergence (approval decided, charge Pending) recovers on same-decision retry; settled row 404s again', async () => {
    const { chargeId, approvalId } = await makeChargeApproval('legacy divergence')
    // Simulate the old shape: queue claimed + notified, charge settle died.
    await Approval.findByIdAndUpdate(approvalId, {
      $set: {
        status: bookcarsTypes.ApprovalDecision.Approved,
        decidedBy: manager._id,
        decidedAt: new Date(),
        decisionReason: 'R24 legacy decision',
      },
    })

    const recovered = await appRequest(app).post(`/api/approvals/${approvalId}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R24 legacy decision' })
    expect(recovered.status).toBe(200)
    const charge = await ContractCharge.findById(chargeId).lean()
    expect(charge?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    expect(charge?.decisionNote).toBe('R24 legacy decision')

    const again = await appRequest(app).post(`/api/approvals/${approvalId}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R24 legacy decision' })
    expect(again.status).toBe(404)
  })
})

describe('R24 #9 - notification counter race', () => {
  it('20 parallel first notifications: counter = 20, 20 rows, no throw', async () => {
    const user = await makeUser('counter-race', bookcarsTypes.UserType.Staff)
    await Promise.all(Array.from({ length: 20 }, (_, i) => createInAppNotification(user._id, `R24 counter ${i}`)))
    expect(await Notification.countDocuments({ user: user._id })).toBe(20)
    const counterRow = await NotificationCounter.findOne({ user: user._id }).lean()
    expect(counterRow?.count).toBe(20)
  })
})
