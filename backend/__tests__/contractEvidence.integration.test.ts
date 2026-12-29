import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as types from ':bookcars-types'
import app from '../src/app'
import * as db from '../src/utils/databaseHelper'
import * as auth from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import ContractInspection from '../src/models/ContractInspection'
import ContractCharge from '../src/models/ContractCharge'
import ContractSnapshot from '../src/models/ContractSnapshot'
import AgencyMembership from '../src/models/AgencyMembership'
import { postRentalPayment } from '../src/utils/ledger'

const ids: Record<string, mongoose.Types.ObjectId[]> = { users: [], cars: [], bookings: [], locations: [], values: [], inspections: [], charges: [], snapshots: [], memberships: [] }
const ownedFiles: string[] = []
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
let supplier: env.User; let otherSupplier: env.User; let driver: env.User; let booking: env.Booking; let token: string; let otherToken: string; let adminToken: string; let counterToken: string

beforeAll(async () => {
  await db.connect(env.DB_URI, false, false)
  supplier = await new User({ email: `contract-supplier-${suffix}@test.bookcars.ma`, fullName: 'Contract supplier', type: types.UserType.Supplier, active: true, verified: true, language: 'en' }).save(); ids.users.push(supplier._id)
  otherSupplier = await new User({ email: `contract-other-${suffix}@test.bookcars.ma`, fullName: 'Other supplier', type: types.UserType.Supplier, active: true, verified: true, language: 'en' }).save(); ids.users.push(otherSupplier._id)
  driver = await new User({ email: `contract-driver-${suffix}@test.bookcars.ma`, fullName: 'Contract driver', type: types.UserType.User, active: true, verified: true, language: 'en' }).save(); ids.users.push(driver._id)
  const value = await new LocationValue({ language: 'en', value: `Evidence ${suffix}` }).save(); ids.values.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save(); ids.locations.push(location._id)
  const car = await new Car({ name: `Evidence car ${suffix}`, supplier: supplier._id, minimumAge: 21, locations: [location._id], dailyPrice: 100, deposit: 300, available: true, type: types.CarType.Diesel, gearbox: types.GearboxType.Automatic, aircon: true, seats: 5, doors: 4, fuelPolicy: types.FuelPolicy.FreeTank, mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0, range: types.CarRange.Midi, multimedia: [], rating: 5 }).save(); ids.cars.push(car._id)
  // Wave 2.5 — `Reserved` no longer passes the handover gate (it reserved
  // the car and unlocked handover with no payment behind it). The evidence
  // flow needs a paid booking, so the fixture uses `Paid` here; the
  // Reserved → confirm → pay path is covered by wave2.integration.test.ts.
  booking = await new Booking({ supplier: supplier._id, car: car._id, driver: driver._id, pickupLocation: location._id, dropOffLocation: location._id, from: new Date(Date.now() + 86400000), to: new Date(Date.now() + 3 * 86400000), status: types.BookingStatus.Paid, lifecycle: types.ContractLifecycle.Draft, price: 300, cancellation: false, amendments: false, theftProtection: false, collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false }).save(); ids.bookings.push(booking._id)
  const passwordHash = await auth.hashPassword('Un1tTest5')
  const admin = await new User({ fullName: 'Contract evidence admin', email: `contract-admin-${suffix}@test.bookcars.ma`, language: 'en', password: passwordHash, type: types.UserType.Admin, active: true, verified: true }).save(); ids.users.push(admin._id)
  adminToken = await auth.encryptJWT({ id: admin._id.toString() })
  token = await auth.encryptJWT({ id: supplier._id.toString() })
  otherToken = await auth.encryptJWT({ id: otherSupplier._id.toString() })
  // Counter staff: their charges stay Pending (owner/manager charges
  // auto-approve, 2026-12-23 ruling), which the blocked-completion
  // leg below needs.
  const counter = await new User({ email: `contract-counter-${suffix}@test.bookcars.ma`, fullName: 'Contract counter', type: types.UserType.Staff, active: true, verified: true, language: 'en' }).save(); ids.users.push(counter._id)
  const membership = await new AgencyMembership({ supplier: supplier._id, user: counter._id, role: types.AgencyRole.CounterAgent, status: types.AgencyMembershipStatus.Active }).save(); ids.memberships.push(membership._id)
  counterToken = await auth.encryptJWT({ id: counter._id.toString() })
})

afterAll(async () => {
 for (const filename of ownedFiles) {
   const target = path.resolve(env.CDN_CONTRACTS, `inspection_${booking?._id}_${filename}`)
   if (await fs.stat(target).then(() => true).catch(() => false)) await fs.unlink(target)
 }
 await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } }); await ContractSnapshot.deleteMany({ _id: { $in: ids.snapshots } }); await ContractCharge.deleteMany({ _id: { $in: ids.charges } }); await ContractInspection.deleteMany({ _id: { $in: ids.inspections } }); await Booking.deleteMany({ _id: { $in: ids.bookings } }); await Car.deleteMany({ _id: { $in: ids.cars } }); await Location.deleteMany({ _id: { $in: ids.locations } }); await LocationValue.deleteMany({ _id: { $in: ids.values } }); await User.deleteMany({ _id: { $in: ids.users } }); await db.close()
})

test('persists inspections, reviews charges, and creates a versioned PDF snapshot', async () => {
  const base = `/api/contract-operations/${booking._id}`
  // GA-P2-SEC-FIX-01: real JFIF bytes - the previous plain-text fixture was itself
  // the extension-spoof pattern that F-SEC-2 content validation now rejects.
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])
  const upload = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, token)
    .attach('file', photoBytes, { filename: 'evidence.jpg', contentType: 'image/jpeg' })
  expect(upload.status).toBe(201); expect(upload.body.kind).toBe('photo'); ownedFiles.push(upload.body.filename)
  const fetched = await appRequest(app).get(`${base}/files/${upload.body.filename}`).set(env.X_ACCESS_TOKEN, token)
  expect(fetched.status).toBe(200); expect(Buffer.from(fetched.body).toString('hex')).toBe(photoBytes.toString('hex'))
  const otherDenied = await appRequest(app).get(`${base}/files/${upload.body.filename}`).set(env.X_ACCESS_TOKEN, otherToken)
  expect(otherDenied.status).toBe(404)
  const deleted = await appRequest(app).delete(`${base}/files/${upload.body.filename}`).set(env.X_ACCESS_TOKEN, token)
  expect(deleted.status).toBe(200); ownedFiles.pop()
  // Next pass - the inspections below need a photo each: upload one per
  // leg (the returned filename is the stored name).
  const handoverUpload = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, token)
    .attach('file', photoBytes, { filename: 'handover.jpg', contentType: 'image/jpeg' })
  expect(handoverUpload.status).toBe(201); ownedFiles.push(handoverUpload.body.filename)
  const returnUpload = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, token)
    .attach('file', photoBytes, { filename: 'return.jpg', contentType: 'image/jpeg' })
  expect(returnUpload.status).toBe(201); ownedFiles.push(returnUpload.body.filename)
  // 2.2: handover is balance-based now — the fixture's Paid status
  // alone no longer opens the gate. The rent (300, the booking price)
  // is posted at the counter first. R15-B5: a snapshot-less booking
  // now owes the car's deposit clamped into [1,500-5,000] (car
  // deposit 300 -> 1,500), so the deposit is recorded too.
  await postRentalPayment({
    bookingId: booking._id.toString(), date: new Date(), amount: 300,
    currency: 'MAD', method: types.RentalPaymentMethod.Cash,
    purpose: types.RentalPaymentPurpose.Rent,
    source: types.RentalPaymentSource.Manual, actorId: supplier._id,
  })
  await postRentalPayment({
    bookingId: booking._id.toString(), date: new Date(), amount: 1500,
    currency: 'MAD', method: types.RentalPaymentMethod.Cash,
    purpose: types.RentalPaymentPurpose.Deposit,
    source: types.RentalPaymentSource.Manual, actorId: supplier._id,
  })
  const handover = await appRequest(app).post(`${base}/handover`).set(env.X_ACCESS_TOKEN, token).send({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: [handoverUpload.body.filename] })
  expect(handover.status).toBe(201); ids.inspections.push(handover.body.inspection._id)
  const returned = await appRequest(app).post(`${base}/return`).set(env.X_ACCESS_TOKEN, token).send({ occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: [returnUpload.body.filename] })
  expect(returned.status).toBe(201); ids.inspections.push(returned.body.inspection._id); expect(returned.body.booking.lifecycle).toBe(types.ContractLifecycle.ReturnReview)
  const charge = await appRequest(app).post(`${base}/charges`).set(env.X_ACCESS_TOKEN, token).send({ type: types.ContractChargeType.Damage, amount: 150, currency: 'MAD', reason: 'Bumper mark review' })
  expect(charge.status).toBe(201); ids.charges.push(charge.body._id)
  // 2026-12-23 owner ruling: an Owner-created charge below the
  // approvals threshold is auto-approved at creation (who/when
  // stamped); deciding it again is idempotent, never a flip.
  expect(charge.body.status).toBe(types.ApprovalDecision.Approved)
  const decision = await appRequest(app).post(`${base}/charges/${charge.body._id}/decide`).set(env.X_ACCESS_TOKEN, adminToken).send({ decision: types.ApprovalDecision.Approved, note: 'Reviewed with return inspection' })
  expect(decision.status).toBe(200); expect(decision.body.status).toBe(types.ApprovalDecision.Approved)
  const snapshot = await appRequest(app).post(`${base}/snapshots`).set(env.X_ACCESS_TOKEN, token)
  expect(snapshot.status).toBe(201); ids.snapshots.push(snapshot.body._id); expect(snapshot.body.version).toBe(1); expect(snapshot.body.pdfFile).toMatch(/\.pdf$/); expect(snapshot.body.contentHash).toHaveLength(64)
  const pdf = await appRequest(app).get(`${base}/snapshots/${snapshot.body.pdfFile}`).set(env.X_ACCESS_TOKEN, token)
  expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf'); expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF')
  // A counter-created charge stays Pending for a second person.
  const pending = await appRequest(app).post(`${base}/charges`).set(env.X_ACCESS_TOKEN, counterToken).send({ type: types.ContractChargeType.Fee, amount: 25, currency: 'MAD', reason: 'Pending admin review' })
  expect(pending.status).toBe(201); ids.charges.push(pending.body._id)
  expect(pending.body.status).toBe(types.ApprovalDecision.Pending)
  const blocked = await appRequest(app).post(`${base}/complete`).set(env.X_ACCESS_TOKEN, token)
  expect(blocked.status).toBe(409)
  const rejected = await appRequest(app).post(`${base}/charges/${pending.body._id}/decide`).set(env.X_ACCESS_TOKEN, adminToken).send({ decision: types.ApprovalDecision.Rejected, note: 'Not chargeable' })
  expect(rejected.status).toBe(200)
  // The approved 150 MAD charge stands: it is collected at the counter
  // before completion (the 2.2 balance gate blocks a close with an
  // unpaid approved charge unless a reason is recorded).
  // R8-08 fixture fix — a Charge credit needs a deposit held: the
  // 1,500 deposit recorded before handover (R15-B5) covers it.
  // R13-LIFE-07 — the collected deposit completes below with an
  // explicit disposition (no settlement supplied).
  // P0 18 Dec netting: rent paid (300) exceeds the 2-day rental total
  // (200), so the overpayment already covers part of the approved 150
  // charge; a manual Charge credit for the full 150 would double-collect
  // (OVERPAYMENT). Completion nets it; no Charge post here.
  // The pending charge was decided (rejected) after the first snapshot,
  // so completion demands a fresh one (Wave 2.8 C5).
  const snapshot2 = await appRequest(app).post(`${base}/snapshots`).set(env.X_ACCESS_TOKEN, token)
  expect(snapshot2.status).toBe(201); ids.snapshots.push(snapshot2.body._id); expect(snapshot2.body.version).toBe(2)
  const completed = await appRequest(app).post(`${base}/complete`).set(env.X_ACCESS_TOKEN, token).send({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' }, overpaidDisposition: { action: 'keep', reason: 'Customer agreed the agency keeps the unused rent' } })
  expect(completed.status).toBe(200); expect(completed.body.booking.lifecycle).toBe(types.ContractLifecycle.Completed)
})



