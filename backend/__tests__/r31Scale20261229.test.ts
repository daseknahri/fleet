import 'dotenv/config'
import fs from 'node:fs'
import os from 'node:os'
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
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import Invoice from '../src/models/Invoice'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import RentalPayment from '../src/models/RentalPayment'

// GA R31 lane — gap-hunt #4 + #5.
//  #4 contract attachments (video up to 50 MB) upload to a temp file
//     on disk (diskStorage mirroring inspection-upload), never heap:
//     size/ext/content limits byte-identical, temp file removed on
//     success, refusal and error.
//  #5 finance lists (cash sessions/movements, invoices, maintenance
//     expenses, rental payments) are always one bounded page
//     {rows,total,page,size}; no page/size defaults to page 1 x 50
//     with the total pinned, pages tile with no overlap.
//  #5 journal CSV streams via an aggregation cursor with no
//     movement row cap: header/columns/escaping/BOM/CRLF, summary
//     and unlinked sections preserved, totals exact past the batch.
// All fixtures synthetic, removed by exact ID / supplier in afterAll.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  storedFiles: [] as string[],
}

let supplierA: any
let supplierB: any
let bookingLive: any
let bookingTrashed: any
let journalSession: any
let ownerToken = ''
let ownerBToken = ''

const BULK = 60
const JOURNAL_BULK = 1200

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `ga-r31-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R31 ${label}`,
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

const get = (token: string, url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, token)

const tmpContractFiles = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('ga-contract-'))

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('agency-a', bookcarsTypes.UserType.Supplier)
  supplierB = await makeUser('agency-b', bookcarsTypes.UserType.Supplier)
  const driver = await makeUser('driver', bookcarsTypes.UserType.User)
  ownerToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  ownerBToken = await authHelper.encryptJWT({ id: supplierB._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R31 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: 'R31 Car, "One"',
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
  bookingLive = await makeBooking('R31-LIVE-1')
  bookingTrashed = await makeBooking('R31-TRASH-1')
  await Booking.updateOne({ _id: bookingTrashed._id }, { $set: { deletedAt: new Date('2026-06-10T08:00:00.000Z') } })

  const t0 = new Date('2026-01-01T00:00:00.000Z').getTime()
  const at = (i: number) => new Date(t0 + i * 60000)

  // Cash sessions: 60 closed cash + the open bank journal session.
  await CashSession.collection.insertMany(Array.from({ length: BULK }, (_, i) => ({
    supplier: supplierA._id,
    account: bookcarsTypes.CashAccountType.Cash,
    currency: 'MAD',
    openedAt: at(i),
    openedBy: supplierA._id,
    openingBalance: 0,
    status: bookcarsTypes.CashSessionStatus.Closed,
    createdAt: at(i),
    updatedAt: at(i),
  })))
  journalSession = await new CashSession({
    supplier: supplierA._id,
    account: bookcarsTypes.CashAccountType.Bank,
    currency: 'MAD',
    openedAt: at(0),
    openedBy: supplierA._id,
    openingBalance: 100,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any).save()

  // Invoices / expenses / payments: 60 each for agency A.
  await Invoice.collection.insertMany(Array.from({ length: BULK }, (_, i) => ({
    supplier: supplierA._id,
    // One active invoice per (booking, supplier): distinct orphan
    // booking ids keep the 60-row book legal.
    booking: new mongoose.Types.ObjectId(),
    number: `R31-INV-${i}`,
    status: bookcarsTypes.InvoiceStatus.Draft,
    currency: 'MAD',
    subtotal: 100,
    taxAmount: 0,
    total: 100,
    paidAmount: 0,
    payments: [],
    createdAt: at(i),
    updatedAt: at(i),
  })))
  const expenseDocs: any[] = Array.from({ length: BULK }, (_, i) => ({
    supplier: supplierA._id,
    car: car._id,
    date: at(i),
    type: bookcarsTypes.MaintenanceExpenseType.Fuel,
    amount: 40,
    vendor: 'R31 Vendor',
    createdAt: at(i),
    updatedAt: at(i),
  }))
  // The journal expense row: formula-injection vendor, linked below.
  const journalExpenseId = new mongoose.Types.ObjectId()
  expenseDocs.push({
    _id: journalExpenseId,
    supplier: supplierA._id,
    car: car._id,
    date: at(5000),
    type: bookcarsTypes.MaintenanceExpenseType.Fuel,
    amount: 40,
    vendor: '=R31 Vendor',
    createdAt: at(5000),
    updatedAt: at(5000),
  })
  await MaintenanceExpense.collection.insertMany(expenseDocs)
  const journalExpensePaymentId = new mongoose.Types.ObjectId()
  await MaintenanceExpensePayment.collection.insertOne({
    _id: journalExpensePaymentId,
    supplier: supplierA._id,
    expense: journalExpenseId,
    date: at(5000),
    amount: 40,
    method: bookcarsTypes.RentalPaymentMethod.Cash,
    createdAt: at(5000),
    updatedAt: at(5000),
  })

  const paymentDocs: any[] = Array.from({ length: BULK }, (_, i) => ({
    supplier: supplierA._id,
    booking: bookingLive._id,
    date: at(i),
    amount: 10,
    currency: 'MAD',
    // Card + linked session: bulk rows never pollute the journal
    // unlinked reconciliation.
    method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
    cashSession: journalSession._id,
    createdAt: at(i),
    updatedAt: at(i),
  }))
  // Unlinked cash + bank specials for the journal sections, and a
  // trashed-booking cash payment that must stay out of them.
  const unlinkedCashId = new mongoose.Types.ObjectId()
  const unlinkedBankId = new mongoose.Types.ObjectId()
  const trashedPaymentId = new mongoose.Types.ObjectId()
  paymentDocs.push(
    {
      _id: unlinkedCashId, supplier: supplierA._id, booking: bookingLive._id, date: at(6000),
      amount: 123, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
      createdAt: at(6000), updatedAt: at(6000),
    },
    {
      _id: unlinkedBankId, supplier: supplierA._id, booking: bookingLive._id, date: at(6001),
      amount: 45, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
      createdAt: at(6001), updatedAt: at(6001),
    },
    {
      _id: trashedPaymentId, supplier: supplierA._id, booking: bookingTrashed._id, date: at(6002),
      amount: 999, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
      createdAt: at(6002), updatedAt: at(6002),
    },
  )
  await RentalPayment.collection.insertMany(paymentDocs)

  // Journal movements: 1,200 bulk confirmed In rent 10 (past the
  // 500-row cursor batch) + specials.
  const movementDocs: any[] = Array.from({ length: JOURNAL_BULK }, (_, i) => ({
    supplier: supplierA._id,
    session: journalSession._id,
    account: bookcarsTypes.CashAccountType.Bank,
    currency: 'MAD',
    date: at(i),
    direction: bookcarsTypes.CashMovementDirection.In,
    amount: 10,
    source: bookcarsTypes.CashMovementSource.Manual,
    status: 'confirmed',
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    reference: `R31-BULK-${i}`,
    createdAt: at(i),
    updatedAt: at(i),
  }))
  movementDocs.push(
    {
      supplier: supplierA._id, session: journalSession._id, account: bookcarsTypes.CashAccountType.Bank,
      currency: 'MAD', date: at(5000), direction: bookcarsTypes.CashMovementDirection.Out, amount: 40,
      source: bookcarsTypes.CashMovementSource.ExpensePayment, status: 'confirmed',
      expensePayment: journalExpensePaymentId, reference: 'R31-EXPENSE',
      createdAt: at(5000), updatedAt: at(5000),
    },
    {
      supplier: supplierA._id, session: journalSession._id, account: bookcarsTypes.CashAccountType.Bank,
      currency: 'MAD', date: at(5001), direction: bookcarsTypes.CashMovementDirection.In, amount: 500,
      source: bookcarsTypes.CashMovementSource.Manual, status: 'confirmed',
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit, reference: 'R31-DEPOSIT',
      createdAt: at(5001), updatedAt: at(5001),
    },
    {
      supplier: supplierA._id, session: journalSession._id, account: bookcarsTypes.CashAccountType.Bank,
      currency: 'MAD', date: at(5002), direction: bookcarsTypes.CashMovementDirection.Out, amount: 30,
      source: bookcarsTypes.CashMovementSource.Manual, status: 'pending',
      reference: 'R31-PENDING', note: '=R31 formula note',
      createdAt: at(5002), updatedAt: at(5002),
    },
    {
      supplier: supplierA._id, session: journalSession._id, account: bookcarsTypes.CashAccountType.Bank,
      currency: 'MAD', date: at(5003), direction: bookcarsTypes.CashMovementDirection.In, amount: 77,
      source: bookcarsTypes.CashMovementSource.RentalPayment, status: 'confirmed',
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, rentalPayment: trashedPaymentId,
      reference: 'R31-TRASHED', createdAt: at(5003), updatedAt: at(5003),
    },
  )
  await CashMovement.collection.insertMany(movementDocs)
})

afterAll(async () => {
  for (const filename of ids.storedFiles) {
    await fs.promises.unlink(path.resolve(env.CDN_CONTRACTS, `inspection_${bookingLive._id}_${filename}`)).catch(() => undefined)
  }
  await CashMovement.deleteMany({ supplier: supplierA._id })
  await CashSession.deleteMany({ supplier: supplierA._id })
  await Invoice.deleteMany({ supplier: supplierA._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplierA._id })
  await MaintenanceExpense.deleteMany({ supplier: supplierA._id })
  await RentalPayment.deleteMany({ supplier: supplierA._id })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R31 finance lists — always one bounded page, total pinned', () => {
  const lists: Array<{ name: string, url: string, total: number }> = [
    { name: 'cash sessions (cash account)', url: '/api/cash/sessions?account=cash', total: BULK },
    { name: 'cash movements', url: '', total: JOURNAL_BULK + 4 },
    { name: 'invoices', url: '/api/invoices', total: BULK },
    { name: 'maintenance expenses', url: '/api/maintenance-expenses', total: BULK + 1 },
    { name: 'rental payments', url: '/api/rental-payments', total: BULK + 2 }, // trashed-booking payment excluded by default
  ]

  it.each(lists)('$name: no params defaults to page 1 x 50, page 2 tiles, no overlap', async ({ url, total }) => {
    const base = url || `/api/cash/sessions/${journalSession._id}/movements`
    const sep = base.includes('?') ? '&' : '?'
    const first = await get(ownerToken, base)
    expect(first.status).toBe(200)
    expect(Array.isArray(first.body)).toBe(false)
    expect(first.body.page).toBe(1)
    expect(first.body.size).toBe(50)
    expect(first.body.total).toBe(total)
    expect(first.body.rows).toHaveLength(50)

    const second = await get(ownerToken, `${base}${sep}page=2&size=50`)
    expect(second.status).toBe(200)
    expect(second.body.total).toBe(total)
    expect(second.body.rows).toHaveLength(Math.min(50, total - 50))
    const seen = new Set(first.body.rows.map((row: any) => row._id))
    for (const row of second.body.rows) {
      expect(seen.has(row._id)).toBe(false)
    }

    const past = await get(ownerToken, `${base}${sep}page=999&size=50`)
    expect(past.body.rows).toHaveLength(0)
    expect(past.body.total).toBe(total)

    for (const bad of [`${base}${sep}page=0`, `${base}${sep}size=101`, `${base}${sep}size=abc`]) {
      const res = await get(ownerToken, bad)
      expect(res.status).toBe(400)
    }
  })

  it('scope is preserved under the bounded default: agency B sees none of agency A', async () => {
    for (const url of ['/api/cash/sessions', '/api/invoices', '/api/maintenance-expenses', '/api/rental-payments']) {
      const res = await get(ownerBToken, url)
      expect(res.status).toBe(200)
      expect(res.body.total).toBe(0)
      expect(res.body.rows).toEqual([])
    }
  })
})

describe('R31 journal CSV — streamed, complete, columns preserved', () => {
  const HEADER = 'date,direction,source,status,purpose,reference,note,amount,currency,linkedPayment,bookingReference,bookingTrashed,expenseType,expenseCar,expensePlate,expenseVendor'

  it('every movement past the batch, exact header/BOM/CRLF/escaping, summary + unlinked sections', async () => {
    const res = await get(ownerToken, `/api/cash/journal.csv?sessionId=${journalSession._id}`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.headers['content-disposition']).toContain(`gestion-auto-cash-journal-${journalSession._id}.csv`)
    const text = res.text as string
    expect(text.startsWith(`\uFEFF${HEADER}\r\n`)).toBe(true)
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
    const lines = text.split('\r\n')
    // header + 1204 movements + summary (blank + 18: other-income
    // lane added otherIncome/floatIn/unclassifiedManualIn) + unlinked
    // (blank + section + header + 1 cash + section + header + 1 bank)
    // + trailing ''
    expect(lines).toHaveLength(1 + (JOURNAL_BULK + 4) + 19 + 7 + 1)
    expect(lines[lines.length - 1]).toBe('')
    // Newest movement first: the trashed-linked rent, labelled.
    expect(lines[1]).toContain('"R31-TRASHED"')
    expect(lines[1]).toContain('"77.00"')
    expect(lines[1]).toContain('"R31-TRASH-1"')
    expect(lines[1]).toContain('"true"')
    // Formula note + vendor stay escaped; expense columns resolved.
    expect(text).toContain('"\'=R31 formula note"')
    expect(text).toContain('"\'=R31 Vendor"')
    expect(text).toContain('"fuel"')
    expect(text).toContain('"12345-A-6"')
    // Bulk completeness: first and last bulk rows, exact count.
    expect(text).toContain('"R31-BULK-0"')
    expect(text).toContain(`"R31-BULK-${JOURNAL_BULK - 1}"`)
    expect(lines.filter((line) => line.includes('"R31-BULK-'))).toHaveLength(JOURNAL_BULK)
    // Summary: opening 100, income 12000 + 77, expenses 40,
    // deposits 500, pendingOut 30, expected 100+12077+500-40.
    expect(text).toContain('"summary","openingBalance","100.00","MAD"')
    expect(text).toContain('"summary","income","12077.00","MAD"')
    expect(text).toContain('"summary","expenses","40.00","MAD"')
    expect(text).toContain('"summary","deposits","500.00","MAD"')
    expect(text).toContain('"summary","pendingOut","30.00","MAD"')
    expect(text).toContain('"summary","expectedBalance","12637.00","MAD"')
    expect(text).toContain('"summary","trashedIn","77.00","MAD"')
    expect(text).toContain('"summary","trashedCount","1","MAD"')
    expect(text).toContain('"summary","unlinkedCashTotal","123.00","MAD"')
    expect(text).toContain('"summary","unlinkedBankTotal","45.00","MAD"')
    expect(text).toContain('"summary","otherIncome","0.00","MAD"')
    expect(text).toContain('"summary","floatIn","0.00","MAD"')
    expect(text).toContain('"summary","unclassifiedManualIn","0.00","MAD"')
    // Unlinked sections: one cash + one bank row; the trashed
    // booking's 999 payment is not chased here.
    expect(text).toContain('"section","unlinkedCashPayments","count: 1 (showing 1)"')
    expect(text).toContain('"section","unlinkedBankPayments","count: 1 (showing 1)"')
    expect(text).toContain('"123.00"')
    expect(text).not.toContain('"999.00"')
  })

  it('keyword + date filters narrow the stream; expectedBalance stays the session figure', async () => {
    const keyword = await get(ownerToken, `/api/cash/journal.csv?sessionId=${journalSession._id}&keyword=r31-deposit`)
    expect(keyword.status).toBe(200)
    const keywordLines = (keyword.text as string).split('\r\n')
    expect(keywordLines.filter((line) => line.includes('"R31-DEPOSIT"'))).toHaveLength(1)
    expect(keyword.text).not.toContain('R31-BULK-0')
    expect(keyword.text).toContain('"summary","deposits","500.00","MAD"')
    expect(keyword.text).toContain('"summary","income","0.00","MAD"')

    const window = await get(ownerToken, `/api/cash/journal.csv?sessionId=${journalSession._id}&from=2026-01-01&to=2026-01-01`)
    expect(window.status).toBe(200)
    // Casablanca day 2026-01-01 covers the bulk minutes of that day
    // only; the summary expectedBalance is still the whole session.
    expect(window.text).toContain('"summary","expectedBalance","12637.00","MAD"')
    expect(window.text).not.toContain('R31-DEPOSIT')
  })

  it('invalid session/date refuse before any CSV byte; foreign agency gets no journal', async () => {
    for (const url of [
      '/api/cash/journal.csv?sessionId=not-an-id',
      `/api/cash/journal.csv?sessionId=${journalSession._id}&from=not-a-date`,
    ]) {
      const res = await get(ownerToken, url)
      expect(res.status).toBe(400)
      expect(res.text).not.toContain(HEADER)
    }
    const missing = await get(ownerToken, `/api/cash/journal.csv?sessionId=${new mongoose.Types.ObjectId()}`)
    expect(missing.status).toBe(404)
    const foreign = await get(ownerBToken, `/api/cash/journal.csv?sessionId=${journalSession._id}`)
    expect(foreign.status).toBe(404)
    expect(foreign.text).not.toContain(HEADER)
  })

  it('source pin: journalCsv streams via cursor and never builds the whole document', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src', 'controllers', 'cashController.ts'), 'utf8')
    const section = source.slice(source.indexOf('export const journalCsv'))
    expect(section).toContain('.cursor({ batchSize: 500 })')
    expect(section).not.toContain('csvDocument(')
    expect(section).not.toContain('buildJournal(')
    expect(section).not.toContain('lines.map')
  })
})

describe('R31 contract upload — disk storage, limits and cleanup preserved', () => {
  const mp4 = (bytes: number) => {
    const buffer = Buffer.alloc(bytes)
    buffer.write('ftypisom', 4, 'ascii')
    return buffer
  }
  const png = (bytes: number) => {
    const buffer = Buffer.alloc(bytes)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer)
    return buffer
  }
  const upload = (kind: string, buffer: Buffer, filename: string, extra: Record<string, string> = {}) => {
    let request = appRequest(app)
      .post(`/api/contract-operations/${bookingLive._id}/files`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .field('kind', kind)
    for (const [key, value] of Object.entries(extra)) {
      request = request.field(key, value)
    }
    return request.attach('file', buffer, filename)
  }

  it('a 6 MB video (past the 5 MB photo cap) uploads from disk and leaves no temp file', async () => {
    const before = tmpContractFiles()
    const res = await upload('video', mp4(6 * 1024 * 1024), 'walkaround.mp4')
    expect(res.status).toBe(201)
    expect(res.body.kind).toBe('video')
    expect(res.body.filename).toMatch(/^video-.*\.mp4$/)
    ids.storedFiles.push(res.body.filename)
    const stored = path.resolve(env.CDN_CONTRACTS, `inspection_${bookingLive._id}_${res.body.filename}`)
    expect(fs.statSync(stored).size).toBe(6 * 1024 * 1024)
    expect(tmpContractFiles()).toEqual(before)
  })

  it('photo + signature uploads keep their kinds; temp files are cleaned', async () => {
    const before = tmpContractFiles()
    const photo = await upload('photo', png(2048), 'front.png')
    expect(photo.status).toBe(201)
    expect(photo.body.filename).toMatch(/^photo-.*\.png$/)
    ids.storedFiles.push(photo.body.filename)
    const signature = await upload('signature', png(2048), 'sign.png', { inspectionType: 'handover' })
    expect(signature.status).toBe(201)
    expect(signature.body.filename).toMatch(/^signature-handover-.*\.png$/)
    ids.storedFiles.push(signature.body.filename)
    expect(tmpContractFiles()).toEqual(before)
  })

  it('wrong content, oversize photo and webp signature are refused, temp cleaned every time', async () => {
    const before = tmpContractFiles()
    const wrongContent = await upload('video', Buffer.from('not a video at all'), 'fake.mp4')
    expect(wrongContent.status).toBe(400)
    const oversizePhoto = await upload('photo', png(5 * 1024 * 1024 + 1), 'huge.png')
    expect(oversizePhoto.status).toBe(400)
    const webp = Buffer.alloc(64)
    webp.write('RIFF', 0, 'ascii')
    webp.write('WEBP', 8, 'ascii')
    const badSignature = await upload('signature', webp, 'sign.webp', { inspectionType: 'return' })
    expect(badSignature.status).toBe(400)
    const wrongExt = await upload('video', mp4(2048), 'walkaround.exe')
    expect(wrongExt.status).toBe(400)
    expect(tmpContractFiles()).toEqual(before)
  })

  it('source pin: the route is diskStorage with the 50 MB limit, never memoryStorage', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'contractOperationRoutes.ts'), 'utf8')
    expect(source).toContain('multer.diskStorage')
    expect(source).toContain('os.tmpdir()')
    expect(source).toContain('fileSize: 50 * 1024 * 1024')
    expect(source).not.toContain('multer.memoryStorage')
    const controller = fs.readFileSync(path.join(process.cwd(), 'src', 'controllers', 'contractOperationController.ts'), 'utf8')
    const section = controller.slice(controller.indexOf('export const uploadFile'), controller.indexOf('export const getFile'))
    expect(section).not.toContain('file.buffer')
    expect(section).toContain('fs.copyFile')
    expect(section).toContain('fs.unlink(req.file.path)')
  })
})
