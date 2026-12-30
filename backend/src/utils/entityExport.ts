import * as bookcarsTypes from ':bookcars-types'
import Car from '../models/Car'
import User from '../models/User'
import Booking from '../models/Booking'
import Location from '../models/Location'
import MaintenanceExpense from '../models/MaintenanceExpense'
import { IMPORT_COLUMNS, ImportEntity } from './importWorkbook'
import { AgencyPermission, hasAgencyPermission, AgencyContext } from './agencyAuthorization'
import { roleSeesMoney } from './moneyMasking'

/**
 * R34 gap-hunt #3 - entity CSV export, the missing half of import.
 *
 * Columns are EXACTLY the import template columns
 * (IMPORT_COLUMNS in importWorkbook.ts, same order), so an export
 * re-imports through the existing .xlsx importer after a save-as:
 * locations are ';'-joined location names, bookings/expenses name
 * the car by plate and the client by email, dates are ISO /
 * YYYY-MM-DD - every format the import parsers already accept.
 *
 * Permission-mirrored to the READ surfaces (the route gates on
 * ReadFleet / ReadClients / ReadBookings / ReadExpenses) and
 * field-masked exactly where the reads mask:
 *  - Mechanic sees no money (moneyMasking roleSeesMoney): car
 *    dailyPrice/deposit/fees, booking price and expense
 *    amount/paidAmount are blank. A masked export therefore does
 *    not round-trip the required money columns - by design, the
 *    same fields are absent from that role's read rows.
 *  - Identity numbers (cin/passport/license) are blank without
 *    ReadPrivateDocuments, mirroring userController.getUser
 *    (Accountant/ReadOnly read clients but not identity numbers).
 *  - Car insurance provider/policy are blank for CounterAgent /
 *    Mechanic / Accountant, mirroring stripPolicyFranchiseGps on
 *    the fleet list (ReadOnly is the audit role and keeps them).
 * No document file paths, no RIB/bank fields, no password hashes:
 * only the import columns ever leave.
 *
 * Agency-scoped always (supplier from the authenticated context,
 * never the request), trashed rows excluded (deletedAt: null,
 * the live-list rule), streamed from a bounded-batch cursor with
 * a hard row cap so a huge agency cannot produce an unbounded
 * response.
 */

export type ExportEntity = ImportEntity

export const EXPORT_ENTITIES: ExportEntity[] = ['cars', 'clients', 'bookings', 'expenses']

export const EXPORT_MAX_ROWS = 100000

/** The read permission that gates each entity's export. */
export const EXPORT_READ_PERMISSION: Record<ExportEntity, AgencyPermission> = {
  cars: AgencyPermission.ReadFleet,
  clients: AgencyPermission.ReadClients,
  bookings: AgencyPermission.ReadBookings,
  expenses: AgencyPermission.ReadExpenses,
}

export const exportColumns = (entity: ExportEntity): string[] => (
  IMPORT_COLUMNS[entity].map((column) => column.name)
)

export interface ExportAccess {
  /** Mechanic money masking (roleSeesMoney). */
  seesMoney: boolean
  /** Identity numbers (ReadPrivateDocuments). */
  seesIdentityNumbers: boolean
  /** Car insurance provider/policy (fleet-list policy block). */
  seesCarPolicy: boolean
}

export const exportAccessFor = (
  context: AgencyContext | null | undefined,
  isPlatformAdmin = false,
): ExportAccess => {
  if (isPlatformAdmin) {
    return { seesMoney: true, seesIdentityNumbers: true, seesCarPolicy: true }
  }
  const role = context?.role
  return {
    seesMoney: roleSeesMoney(role),
    seesIdentityNumbers: hasAgencyPermission(context, AgencyPermission.ReadPrivateDocuments),
    seesCarPolicy: ![
      bookcarsTypes.AgencyRole.CounterAgent,
      bookcarsTypes.AgencyRole.Mechanic,
      bookcarsTypes.AgencyRole.Accountant,
    ].includes(role as bookcarsTypes.AgencyRole),
  }
}

/** Columns blanked per entity when the matching access is absent. */
const MASKED_COLUMNS: Record<ExportEntity, { money: string[], identity: string[], policy: string[] }> = {
  cars: {
    money: [
      'dailyPrice', 'deposit', 'cancellation', 'amendments', 'theftProtection',
      'collisionDamageWaiver', 'fullInsurance', 'additionalDriver',
    ],
    identity: [],
    policy: ['insuranceProvider', 'insurancePolicyNumber'],
  },
  clients: {
    money: [],
    identity: ['cinNumber', 'passportNumber', 'licenseNumber'],
    policy: [],
  },
  bookings: {
    money: ['price'],
    identity: [],
    policy: [],
  },
  expenses: {
    money: ['amount', 'paidAmount'],
    identity: [],
    policy: [],
  },
}

const applyMasking = (
  entity: ExportEntity,
  row: Record<string, string>,
  access: ExportAccess,
): Record<string, string> => {
  const masked = MASKED_COLUMNS[entity]
  if (!access.seesMoney) {
    for (const column of masked.money) {
row[column] = ''
}
  }
  if (!access.seesIdentityNumbers) {
    for (const column of masked.identity) {
row[column] = ''
}
  }
  if (!access.seesCarPolicy) {
    for (const column of masked.policy) {
row[column] = ''
}
  }
  return row
}

const text = (value: unknown): string => (value === undefined || value === null ? '' : String(value))

const dateOnly = (value: unknown): string => {
  if (!value) {
return ''
}
  const date = value instanceof Date ? value : new Date(value as string)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

const dateTime = (value: unknown): string => {
  if (!value) {
return ''
}
  const date = value instanceof Date ? value : new Date(value as string)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

const bool = (value: unknown): string => (value === undefined || value === null ? '' : value ? 'true' : 'false')

export const countExportRows = async (entity: ExportEntity, supplierId: string): Promise<number> => {
  switch (entity) {
    case 'cars':
      return Car.countDocuments({ supplier: supplierId, deletedAt: null })
    case 'clients':
      return User.countDocuments({ supplier: supplierId, type: bookcarsTypes.UserType.User, deletedAt: null })
    case 'bookings':
      return Booking.countDocuments({ supplier: supplierId, deletedAt: null })
    case 'expenses':
      return MaintenanceExpense.countDocuments({ supplier: supplierId })
    default:
      return 0
  }
}

/**
 * Stream export rows (column name -> cell text) for one agency.
 * Bounded memory: cursor batchSize 500 like the payments CSV,
 * at most EXPORT_MAX_ROWS rows.
 */
export async function* streamExportRows(
  entity: ExportEntity,
  supplierId: string,
  access: ExportAccess,
  maxRows: number = EXPORT_MAX_ROWS,
): AsyncGenerator<Record<string, string>> {
  let emitted = 0
  const room = () => emitted < maxRows

  if (entity === 'cars') {
    // Location names the importer matches on: agency-owned or
    // shared/global locations, English value preferred (the
    // importer accepts any language value).
    const locations = await Location.find({
      $or: [{ supplier: supplierId }, { supplier: null }, { supplier: { $exists: false } }],
    }).populate<{ values: { language?: string, value?: string }[] }>('values').lean()
    const nameById = new Map<string, string>()
    for (const location of locations as Record<string, any>[]) {
      const values = Array.isArray(location.values) ? location.values : []
      const preferred = values.find((v: any) => v?.language === 'en' && v?.value) || values.find((v: any) => v?.value)
      if (preferred?.value) {
        nameById.set(String(location._id), String(preferred.value))
      }
    }
    const cursor = Car.find({ supplier: supplierId, deletedAt: null })
      .sort({ createdAt: 1, _id: 1 })
      .lean()
      .cursor({ batchSize: 500 })
    for await (const car of cursor as AsyncIterable<Record<string, any>>) {
      if (!room()) {
break
}
      emitted += 1
      yield applyMasking(entity, {
        name: text(car.name),
        licensePlate: text(car.licensePlate),
        locations: (Array.isArray(car.locations) ? car.locations : [])
          .map((id: unknown) => nameById.get(String(id)) || '')
          .filter(Boolean)
          .join('; '),
        dailyPrice: text(car.dailyPrice),
        deposit: text(car.deposit),
        minimumAge: text(car.minimumAge),
        type: text(car.type),
        gearbox: text(car.gearbox),
        seats: text(car.seats),
        doors: text(car.doors),
        fuelPolicy: text(car.fuelPolicy),
        range: text(car.range),
        aircon: bool(car.aircon),
        mileage: text(car.mileage),
        cancellation: text(car.cancellation),
        amendments: text(car.amendments),
        theftProtection: text(car.theftProtection),
        collisionDamageWaiver: text(car.collisionDamageWaiver),
        fullInsurance: text(car.fullInsurance),
        additionalDriver: text(car.additionalDriver),
        tankCapacityLitres: text(car.tankCapacityLitres),
        insuranceExpiryDate: dateOnly(car.insuranceExpiryDate),
        technicalInspectionExpiryDate: dateOnly(car.technicalInspectionExpiryDate),
        vignetteExpiryDate: dateOnly(car.vignetteExpiryDate),
        make: text(car.make),
        model: text(car.model),
        year: text(car.year),
        odometerKm: text(car.odometerKm),
        insuranceProvider: text(car.insuranceProvider),
        insurancePolicyNumber: text(car.insurancePolicyNumber),
      }, access)
    }
    return
  }

  if (entity === 'clients') {
    const cursor = User.find({ supplier: supplierId, type: bookcarsTypes.UserType.User, deletedAt: null })
      .select(
        'fullName email phone birthDate cinNumber cinExpiry passportNumber passportExpiry '
        + 'licenseNumber licenseExpiry clientType clientStatus companyName companyRegistration '
        + 'companyContactName consentGiven consentScope',
      )
      .sort({ createdAt: 1, _id: 1 })
      .lean()
      .cursor({ batchSize: 500 })
    for await (const client of cursor as AsyncIterable<Record<string, any>>) {
      if (!room()) {
break
}
      emitted += 1
      yield applyMasking(entity, {
        fullName: text(client.fullName),
        email: text(client.email),
        phone: text(client.phone),
        birthDate: dateOnly(client.birthDate),
        cinNumber: text(client.cinNumber),
        cinExpiry: dateOnly(client.cinExpiry),
        passportNumber: text(client.passportNumber),
        passportExpiry: dateOnly(client.passportExpiry),
        licenseNumber: text(client.licenseNumber),
        licenseExpiry: dateOnly(client.licenseExpiry),
        clientType: text(client.clientType),
        clientStatus: text(client.clientStatus),
        companyName: text(client.companyName),
        companyRegistration: text(client.companyRegistration),
        companyContactName: text(client.companyContactName),
        consentGiven: bool(client.consentGiven),
        consentScope: (Array.isArray(client.consentScope) ? client.consentScope : []).join(','),
      }, access)
    }
    return
  }

  if (entity === 'bookings') {
    const cursor = Booking.find({ supplier: supplierId, deletedAt: null })
      .select('car driver from to price status')
      .populate('car', 'licensePlate')
      .populate('driver', 'email')
      .sort({ from: 1, _id: 1 })
      .lean()
      .cursor({ batchSize: 500 })
    for await (const booking of cursor as AsyncIterable<Record<string, any>>) {
      if (!room()) {
break
}
      emitted += 1
      yield applyMasking(entity, {
        carPlate: text(booking.car?.licensePlate),
        clientEmail: text(booking.driver?.email),
        from: dateTime(booking.from),
        to: dateTime(booking.to),
        price: text(booking.price),
        status: text(booking.status),
      }, access)
    }
    return
  }

  // expenses
  const cursor = MaintenanceExpense.find({ supplier: supplierId })
    .select('car date type amount paidAmount vendor note mileage')
    .populate('car', 'licensePlate')
    .sort({ date: 1, _id: 1 })
    .lean()
    .cursor({ batchSize: 500 })
  for await (const expense of cursor as AsyncIterable<Record<string, any>>) {
    if (!room()) {
break
}
    emitted += 1
    yield applyMasking(entity, {
      date: dateOnly(expense.date),
      carPlate: text(expense.car?.licensePlate),
      category: text(expense.type),
      amount: text(expense.amount),
      paidAmount: text(expense.paidAmount),
      vendor: text(expense.vendor),
      note: text(expense.note),
      mileage: text(expense.mileage),
    }, access)
  }
}
