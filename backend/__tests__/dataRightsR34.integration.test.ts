import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'
import mongoose from 'mongoose'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import AgencyMembership from '../src/models/AgencyMembership'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import ContractInspection from '../src/models/ContractInspection'
import InspectionMediaUpload from '../src/models/InspectionMediaUpload'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import User from '../src/models/User'
import { IMPORT_COLUMNS, runImport } from '../src/utils/importWorkbook'
import { exportColumns } from '../src/utils/entityExport'
import { collectRetentionReport } from '../src/utils/retentionReport'

// R34 gap-hunt #2 (retention report-first) + #3 (entity export).
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)
const plateA = `R34A-${suffix.slice(-6).toUpperCase()}`
const plateB = `R34B-${suffix.slice(-6).toUpperCase()}`
const clientEmail = `r34-client-${suffix}@test.bookcars.ma`

let supplierA: any
let supplierB: any
let supplierC: any
let ownerToken: string
let mechanicToken: string
let accountantToken: string
let counterToken: string
let customerToken: string
let location: any
let locationValue: any
let carA: any
let clientA: any
let bookingA: any
const userIds: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []
const writtenFiles: string[] = []

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `r34-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R34 ${label}`,
    language: 'fr',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  userIds.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplierA._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  membershipIds.push(membership._id)
  return authHelper.encryptJWT({ id: user._id.toString() })
}

const get = (url: string, token = ownerToken) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, token)

// Minimal CSV reader for our own export shape (quoted cells, CRLF, BOM).
const parseCsv = (body: string): Record<string, string>[] => {
  const text = body.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        quoted = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.replace(/\r$/, ''))
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  const [header, ...data] = rows.filter((r) => r.length > 1 || r[0])
  return data.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

const exportRows = async (entity: string, token = ownerToken) => {
  const res = await get(`/api/exports/${entity}`, token)
  expect(res.status).toBe(200)
  expect(res.headers['content-type']).toContain('text/csv')
  return { res, rows: parseCsv(res.text) }
}

const writeStored = async (dir: string, name: string, bytes: number) => {
  await fs.promises.mkdir(dir, { recursive: true })
  const target = path.join(dir, name)
  await fs.promises.writeFile(target, Buffer.alloc(bytes, 7))
  writtenFiles.push(target)
  return target
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('owner-a', bookcarsTypes.UserType.Supplier)
  supplierB = await makeUser('owner-b', bookcarsTypes.UserType.Supplier)
  supplierC = await makeUser('owner-c', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  mechanicToken = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  accountantToken = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  counterToken = await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)

  locationValue = await LocationValue.create({ language: 'en', value: `R34 Loc ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })

  const carShape = (supplier: any, plate: string) => ({
    name: `R34 car ${plate}`,
    supplier: supplier._id,
    minimumAge: 21,
    locations: [location._id],
    licensePlate: plate,
    dailyPrice: 300,
    deposit: 5000,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.LikeForLike,
    mileage: -1,
    cancellation: -1,
    amendments: -1,
    theftProtection: -1,
    collisionDamageWaiver: -1,
    fullInsurance: -1,
    additionalDriver: -1,
    range: bookcarsTypes.CarRange.Midi,
    multimedia: [],
    rating: 5,
    blockOnPay: true,
    make: 'Dacia',
    model: 'Logan',
    year: 2021,
    odometerKm: 45200,
    insuranceProvider: 'AtlantaSanad',
    insurancePolicyNumber: 'POL-R34-SECRET',
  })
  carA = await Car.create(carShape(supplierA, plateA) as any)
  await Car.create(carShape(supplierB, plateB) as any)

  // Client with identity numbers + documents at known ages.
  const cinFile = `clientdoc_r34cin_${suffix}.jpg`
  const passportFile = `clientdoc_r34pass_${suffix}.jpg`
  const licenceFile = `clientdoc_r34lic_${suffix}.jpg`
  const otherFile = `clientdoc_r34oth_${suffix}.jpg`
  const legacyLicenceFile = `license_r34legacy_${suffix}.jpg`
  await writeStored(env.CDN_CLIENT_DOCUMENTS, cinFile, 1000)
  await writeStored(env.CDN_CLIENT_DOCUMENTS, passportFile, 2000)
  await writeStored(env.CDN_CLIENT_DOCUMENTS, licenceFile, 3000)
  await writeStored(env.CDN_CLIENT_DOCUMENTS, otherFile, 400)
  await writeStored(env.CDN_LICENSES, legacyLicenceFile, 500)

  clientA = await User.create({
    email: clientEmail,
    // Formula-injection probe: must be apostrophe-escaped in CSV.
    fullName: '=2+5 R34 Client',
    language: 'fr',
    type: bookcarsTypes.UserType.User,
    supplier: supplierA._id,
    active: true,
    verified: true,
    phone: '+212612345678',
    birthDate: new Date('1990-05-17T00:00:00.000Z'),
    cinNumber: 'AB123456',
    passportNumber: 'P1234567',
    licenseNumber: 'LIC-98765',
    clientType: bookcarsTypes.ClientType.Individual,
    clientStatus: bookcarsTypes.ClientStatus.Active,
    consentGiven: true,
    consentScope: ['marketing'],
    license: legacyLicenceFile,
    clientDocuments: [
      { kind: 'cin', file: cinFile, uploadedAt: daysAgo(800), status: 'verified' },
      { kind: 'passport', file: passportFile, uploadedAt: daysAgo(10), status: 'verified' },
      { kind: 'license', file: licenceFile, uploadedAt: daysAgo(800), status: 'verified' },
      { kind: 'other', file: otherFile, uploadedAt: daysAgo(800), status: 'pending' },
    ],
  } as any)
  userIds.push(clientA._id)
  customerToken = await authHelper.encryptJWT({ id: clientA._id.toString() })

  bookingA = await Booking.create({
    supplier: supplierA._id,
    car: carA._id,
    driver: clientA._id,
    pickupLocation: location._id,
    dropOffLocation: location._id,
    from: daysAgo(900),
    to: daysAgo(897),
    status: bookcarsTypes.BookingStatus.Paid,
    price: 900,
  } as any)

  await MaintenanceExpense.create({
    supplier: supplierA._id,
    car: carA._id,
    date: daysAgo(30),
    type: bookcarsTypes.MaintenanceExpenseType.Fuel,
    amount: 500,
    paidAmount: 500,
    vendor: 'R34 Fuel Station',
    note: 'R34 expense',
    mileage: 45200,
  } as any)

  // Inspection media: one old saved inspection + one old staging row.
  const photoFile = `r34photo_${suffix}.jpg`
  await writeStored(env.CDN_CONTRACTS, `inspection_${bookingA._id}_${photoFile}`, 7000)
  await ContractInspection.create({
    supplier: supplierA._id,
    booking: bookingA._id,
    car: carA._id,
    type: bookcarsTypes.InspectionType.Handover,
    occurredAt: daysAgo(800),
    photoFiles: [photoFile],
    photos: [{ slot: bookcarsTypes.InspectionPhotoSlot.Front, file: photoFile }],
  } as any)
  await InspectionMediaUpload.create({
    supplier: supplierA._id,
    booking: bookingA._id,
    type: bookcarsTypes.InspectionType.Return,
    kind: 'photo',
    file: `r34staging_${suffix}.jpg`,
    sizeBytes: 1234,
    createdAt: daysAgo(800),
    updatedAt: daysAgo(800),
  } as any)
})

afterAll(async () => {
  await InspectionMediaUpload.deleteMany({ supplier: supplierA._id })
  await ContractInspection.deleteMany({ supplier: supplierA._id })
  await MaintenanceExpense.deleteMany({ supplier: supplierA._id })
  await Booking.deleteMany({ supplier: supplierA._id })
  await Car.deleteMany({ supplier: { $in: [supplierA._id, supplierB._id, supplierC._id] } })
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await Location.findByIdAndDelete(location._id)
  await LocationValue.findByIdAndDelete(locationValue._id)
  for (const file of writtenFiles) {
    await fs.promises.unlink(file).catch(() => undefined)
  }
  await databaseHelper.close()
})

describe('R34 entity export', () => {
  it('columns are exactly the import template columns', () => {
    for (const entity of ['cars', 'clients', 'bookings', 'expenses'] as const) {
      expect(exportColumns(entity)).toEqual(IMPORT_COLUMNS[entity].map((c) => c.name))
    }
  })

  it('owner exports own agency only, in import shape', async () => {
    const cars = await exportRows('cars')
    expect(cars.rows).toHaveLength(1)
    expect(cars.rows[0].licensePlate).toBe(plateA)
    expect(cars.rows[0].locations).toBe(`R34 Loc ${suffix}`)
    expect(cars.rows[0].dailyPrice).toBe('300')
    expect(cars.rows[0].insurancePolicyNumber).toBe('POL-R34-SECRET')
    expect(cars.res.text).not.toContain(plateB)

    const clients = await exportRows('clients')
    expect(clients.rows).toHaveLength(1)
    expect(clients.rows[0].email).toBe(clientEmail)
    expect(clients.rows[0].cinNumber).toBe('AB123456')
    expect(clients.rows[0].birthDate).toBe('1990-05-17')
    expect(clients.rows[0].consentGiven).toBe('true')
    // Formula injection: the leading = is apostrophe-escaped.
    expect(clients.res.text).toContain("'=2+5 R34 Client")
    // No document file paths ever leave.
    expect(clients.res.text).not.toContain('clientdoc_')

    const bookings = await exportRows('bookings')
    expect(bookings.rows).toHaveLength(1)
    expect(bookings.rows[0].carPlate).toBe(plateA)
    expect(bookings.rows[0].clientEmail).toBe(clientEmail)
    expect(bookings.rows[0].price).toBe('900')

    const expenses = await exportRows('expenses')
    expect(expenses.rows).toHaveLength(1)
    expect(expenses.rows[0].carPlate).toBe(plateA)
    expect(expenses.rows[0].category).toBe('fuel')
    expect(expenses.rows[0].amount).toBe('500')
  })

  it('exported rows dry-run clean through the importer (round-trip shape)', async () => {
    const actor = {
      user: { _id: supplierC._id.toString(), type: bookcarsTypes.UserType.Supplier },
      agency: { supplierId: supplierC._id.toString(), role: bookcarsTypes.AgencyRole.Owner },
    }
    for (const entity of ['cars', 'clients', 'expenses'] as const) {
      const { rows } = await exportRows(entity)
      const columns = exportColumns(entity)
      // Emulate the operator flow (open CSV in Excel, save as .xlsx):
      // the formula-injection apostrophe is Excel's text marker, not
      // part of the cell value. The client email is made unique
      // because import is create-only and emails are globally unique
      // - re-importing into an agency that already has the client
      // reports a duplicate row, by existing import design.
      const cells = columns.map((c) => {
        let value = rows[0][c].replace(/^'(?=[=+\-@])/, '')
        if (entity === 'clients' && c === 'email') {
          value = `r34-roundtrip-${suffix}@test.bookcars.ma`
        }
        return value
      })
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('Data')
      sheet.addRow(columns)
      sheet.addRow(cells)
      const buffer = Buffer.from(await workbook.xlsx.writeBuffer() as unknown as ArrayBuffer)
      // Migration order: cars commit first (expenses/bookings name
      // the car by plate inside the target agency), the rest dry-run.
      const report = await runImport(entity, buffer, entity !== 'cars', supplierC._id.toString(), actor as any)
      expect(report.errors).toEqual([])
      expect(report.validRows).toBe(1)
      if (entity === 'cars') {
        expect(report.created).toBe(1)
      }
    }
  })

  it('mechanic masking: no money, no policy, no clients door', async () => {
    const cars = await exportRows('cars', mechanicToken)
    expect(cars.rows[0].dailyPrice).toBe('')
    expect(cars.rows[0].deposit).toBe('')
    expect(cars.rows[0].insurancePolicyNumber).toBe('')
    expect(cars.rows[0].insuranceProvider).toBe('')
    expect(cars.rows[0].licensePlate).toBe(plateA)

    const bookings = await exportRows('bookings', mechanicToken)
    expect(bookings.rows[0].price).toBe('')
    expect(bookings.rows[0].carPlate).toBe(plateA)

    const expenses = await exportRows('expenses', mechanicToken)
    expect(expenses.rows[0].amount).toBe('')
    expect(expenses.rows[0].paidAmount).toBe('')
    expect(expenses.rows[0].category).toBe('fuel')

    const clients = await get('/api/exports/clients', mechanicToken)
    expect(clients.status).toBe(403)
  })

  it('accountant reads clients without identity numbers; counter keeps them, no expenses', async () => {
    const clients = await exportRows('clients', accountantToken)
    expect(clients.rows[0].email).toBe(clientEmail)
    expect(clients.rows[0].cinNumber).toBe('')
    expect(clients.rows[0].passportNumber).toBe('')
    expect(clients.rows[0].licenseNumber).toBe('')

    const cars = await exportRows('cars', accountantToken)
    expect(cars.rows[0].dailyPrice).toBe('300')
    expect(cars.rows[0].insurancePolicyNumber).toBe('')

    const counterClients = await exportRows('clients', counterToken)
    expect(counterClients.rows[0].cinNumber).toBe('AB123456')
    const counterExpenses = await get('/api/exports/expenses', counterToken)
    expect(counterExpenses.status).toBe(403)
  })

  it('customer, cross-agency staff and unknown entity are refused', async () => {
    const customer = await get('/api/exports/bookings', customerToken)
    expect(customer.status).toBe(403)

    const cross = await get(`/api/exports/cars?supplier=${supplierB._id}`, mechanicToken)
    expect(cross.status).toBe(403)

    const unknown = await get('/api/exports/widgets')
    expect(unknown.status).toBe(404)
  })
})

describe('R34 retention report', () => {
  it('counts past-threshold files per kind with sizes and oldest', async () => {
    const report = await collectRetentionReport({
      supplierId: supplierA._id.toString(),
      thresholdsDays: { identity: 365, licence: 365, inspection: 365, other: 365 },
    })
    expect(report.mode).toBe('report-only')
    expect(report.agencies).toHaveLength(1)
    const kinds = report.agencies[0].kinds
    // identity: old CIN (1000B) + fresh passport (2000B)
    expect(kinds.identity.total).toBe(2)
    expect(kinds.identity.wouldBeEligible).toBe(1)
    expect(kinds.identity.wouldBeEligibleBytes).toBe(1000)
    expect(kinds.identity.totalBytes).toBe(3000)
    expect(kinds.identity.oldestAt).toBeTruthy()
    // licence: old licence doc (3000B) + legacy file (fresh mtime)
    expect(kinds.licence.total).toBe(2)
    expect(kinds.licence.wouldBeEligible).toBe(1)
    expect(kinds.licence.wouldBeEligibleBytes).toBe(3000)
    // inspection: saved photo deduped (7000B) + staging row (1234B)
    expect(kinds.inspection.total).toBe(2)
    expect(kinds.inspection.wouldBeEligible).toBe(2)
    expect(kinds.inspection.wouldBeEligibleBytes).toBe(8234)
    // other: one old document
    expect(kinds.other.total).toBe(1)
    expect(kinds.other.wouldBeEligible).toBe(1)
    expect(report.wouldBeEligible).toBe(5)
    // Report-only: every file is still on disk afterwards.
    for (const file of writtenFiles) {
      expect(fs.existsSync(file)).toBe(true)
    }
  })

  it('thresholds move the eligible set; other agency is isolated', async () => {
    const strict = await collectRetentionReport({
      supplierId: supplierA._id.toString(),
      thresholdsDays: { identity: 3650, licence: 3650, inspection: 3650, other: 3650 },
    })
    expect(strict.wouldBeEligible).toBe(0)
    expect(strict.total).toBe(7)

    const other = await collectRetentionReport({ supplierId: supplierB._id.toString() })
    expect(other.total).toBe(0)
    expect(other.agencies[0].supplierId).toBe(supplierB._id.toString())
  })

  it('endpoint is Owner/Manager only and report-only', async () => {
    const ok = await get('/api/retention-report')
    expect(ok.status).toBe(200)
    expect(ok.body.mode).toBe('report-only')
    expect(ok.body.agencies[0].supplierId).toBe(supplierA._id.toString())
    expect(ok.body.thresholdsDays.identity).toBeGreaterThan(0)

    for (const token of [mechanicToken, counterToken, accountantToken, customerToken]) {
      const denied = await get('/api/retention-report', token)
      expect(denied.status).toBe(403)
    }
  })

  it('no delete path exists in the retention module or controller', () => {
    for (const rel of ['../src/utils/retentionReport.ts', '../src/controllers/dataRightsController.ts']) {
      const here = path.dirname(fileURLToPath(import.meta.url))
      const source = fs.readFileSync(path.join(here, rel), 'utf8')
      expect(source).not.toMatch(/unlink|deleteMany|deleteOne|rmSync|fs\.rm|promises\.rm/)
    }
  })
})
