import 'dotenv/config'
import { jest } from '@jest/globals'
import zlib from 'zlib'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Booking from '../src/models/Booking'
import Fine from '../src/models/Fine'
import Reminder from '../src/models/Reminder'
import ReminderFiring from '../src/models/ReminderFiring'
import Agent from '../src/models/Agent'
import AgentSettlement from '../src/models/AgentSettlement'
import RentalPayment from '../src/models/RentalPayment'
import { getAgentFigures, getAgentFiguresBatch } from '../src/utils/agentCommission'
import { isPlausiblePhone, normalizePhone } from '../src/utils/clientAttention'
import { parseDeliveryLeg } from '../src/utils/bookingDelivery'
import { resolvePdfLocale } from '../src/utils/pdfText'
import { buildDocumentRecap, documentRecapLines } from '../src/utils/documentRecap'
import { renderInvoicePdf } from '../src/utils/invoicePdf'
import { renderCashSessionPdf } from '../src/utils/cashSessionPdf'
import { renderCarPdf } from '../src/utils/carPdf'
import { renderReportSummaryPdf } from '../src/utils/reportSummaryPdf'

// GA R28 lane (gap-hunt #6/#7/#8):
//  #6 fines/reminders/agents lists are one bounded server page
//     ({rows,total,page,size}, filters in the query, stable order),
//     agent figures are one batched computation (flat query count,
//     same numbers as the per-agent definition), settlement and
//     firing histories are bounded pages with truthful totals.
//  #7 Arabic-Indic digits are accepted on phone write paths and
//     stored ASCII; admin/frontend validation mirrors the backend.
//  #8 an es agency gets Spanish PDF labels (invoice/devis + recap,
//     cash Z, per-car, period report); fr labels unchanged.
// All fixtures synthetic, removed by exact ID / supplier in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  fines: [] as mongoose.Types.ObjectId[],
  reminders: [] as mongoose.Types.ObjectId[],
  firings: [] as mongoose.Types.ObjectId[],
  agents: [] as mongoose.Types.ObjectId[],
  settlements: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let otherSupplier: any
let ownerToken = ''
let car: any
let driver: any
let location: any
const agents: any[] = []

const ARABIC_PHONE = '٠٦١٢٣٤٥٦٧٨' // 0612345678 in Arabic-Indic digits
const EXTENDED_PHONE = '۰۶۱۲۳۴۵۶۷۸' // same, Extended Arabic-Indic

const get = (url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, ownerToken)

const extractLatinPdfText = (pdf: Buffer): string => {
  const raw = pdf.toString('latin1')
  const parts: string[] = []
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let match: RegExpExecArray | null
  while ((match = streamRe.exec(raw)) !== null) {
    let stream = ''
    try {
      stream = zlib.inflateSync(Buffer.from(match[1] as string, 'latin1')).toString('latin1')
    } catch {
      continue
    }
    const tokenRe = /<([0-9A-Fa-f\s]+)>\s*Tj|\(((?:\\.|[^\\()])*)\)\s*Tj/g
    let token: RegExpExecArray | null
    while ((token = tokenRe.exec(stream)) !== null) {
      if (token[1] !== undefined) {
        const hex = token[1].replace(/\s+/g, '')
        let decoded = ''
        for (let i = 0; i + 2 <= hex.length; i += 2) {
          decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
        }
        parts.push(decoded)
      } else if (token[2] !== undefined) {
        parts.push(token[2].replace(/\\([()\\])/g, '$1'))
      }
    }
  }
  return parts.join('\n')
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  await databaseHelper.prepareUserEmailIndex()
  await User.ensureIndexes()

  const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
    const row = await new User({
      email: `ga-r28-${label}-${suffix}@test.bookcars.ma`,
      fullName: `GA R28 ${label}`,
      language: 'es',
      type,
      active: true,
      verified: true,
      blacklisted: false,
      payLater: true,
    }).save()
    ids.users.push(row._id)
    return row
  }
  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  otherSupplier = await makeUser('other-agency', bookcarsTypes.UserType.Supplier)
  driver = await makeUser('driver', bookcarsTypes.UserType.User)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R28 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  car = await new Car({
    name: 'R28 Car',
    licensePlate: '54321-B-6',
    supplier: supplier._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 500,
    available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any).save()
  ids.cars.push(car._id)

  // 7 fines, newest last by occurredAt; 2 paid, 5 recorded.
  for (let i = 0; i < 7; i += 1) {
    const fine = await Fine.create({
      supplier: supplier._id,
      car: car._id,
      occurredAt: new Date(Date.UTC(2026, 0, i + 1)),
      amount: 100 + i,
      currency: 'MAD',
      status: i < 2 ? bookcarsTypes.FineStatus.Paid : bookcarsTypes.FineStatus.Recorded,
      reference: `R28-FINE-${i}`,
    } as any)
    ids.fines.push(fine._id)
  }
  // A foreign fine must never enter this agency's page or total.
  const foreignFine = await Fine.create({
    supplier: otherSupplier._id, car: car._id, occurredAt: new Date(),
    amount: 999, currency: 'MAD', status: bookcarsTypes.FineStatus.Recorded,
  } as any)
  ids.fines.push(foreignFine._id)

  for (let i = 0; i < 6; i += 1) {
    const reminder = await Reminder.create({
      supplier: supplier._id,
      title: `R28 reminder ${i}`,
      category: i % 2 === 0 ? bookcarsTypes.ReminderCategory.Rent : bookcarsTypes.ReminderCategory.Custom,
      linkType: bookcarsTypes.ReminderLinkType.None,
      recurrence: { kind: bookcarsTypes.ReminderRecurrenceKind.Once },
      firstDueAt: new Date(Date.UTC(2026, 1, i + 1)),
      nextDueAt: new Date(Date.UTC(2026, 1, i + 1)),
      notifyAheadHours: [0],
      channels: { inApp: true, email: false, push: false },
      active: i !== 5,
    } as any)
    ids.reminders.push(reminder._id)
    if (i === 0) {
      for (let f = 0; f < 4; f += 1) {
        const firing = await ReminderFiring.create({
          reminder: reminder._id,
          supplier: supplier._id,
          occurrenceAt: new Date(Date.UTC(2026, 1, 1)),
          offsetHours: f,
          firedAt: new Date(Date.UTC(2026, 1, f + 1)),
          inAppCount: 1,
          emailCount: 0,
          pushCount: 0,
        } as any)
        ids.firings.push(firing._id)
      }
    }
  }

  // 5 agents; agent 0 has a paid booking + settlement, agent 1 an
  // unpaid booking, the rest nothing. Names sort A..E.
  for (let i = 0; i < 5; i += 1) {
    const agent = await Agent.create({
      supplier: supplier._id,
      name: `R28 Agent ${String.fromCharCode(65 + i)}`,
      phone: `066100000${i}`,
      type: bookcarsTypes.AgentType.Other,
      commissionMode: bookcarsTypes.CommissionMode.Percent,
      commissionValue: 10,
      active: i !== 4,
    } as any)
    ids.agents.push(agent._id)
    agents.push(agent)
  }
  const makeBooking = async (agentId: mongoose.Types.ObjectId) => {
    const now = Date.now()
    const booking = await Booking.create({
      supplier: supplier._id, car: car._id, driver: driver._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: new Date(now - 5 * 86400000), to: new Date(now - 3 * 86400000),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      price: 1000, cancellation: true,
      financialSnapshot: {
        version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
        mode: bookcarsTypes.CheckoutPaymentMode.Full,
        rentalTotal: 1000, depositAmount: 1000,
        amountDueNow: 1000, amountDueNowInPaymentCurrency: 1000,
        quotedAt: new Date(),
      },
      agent: { agent: agentId, mode: bookcarsTypes.CommissionMode.Percent, value: 10, amount: 100 },
    } as any)
    ids.bookings.push(booking._id)
    return booking
  }
  const paidBooking = await makeBooking(agents[0]._id)
  const payment = await RentalPayment.create({
    supplier: supplier._id, booking: paidBooking._id, date: new Date(), amount: 1000,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  ids.payments.push(payment._id)
  await makeBooking(agents[1]._id)
  for (let i = 0; i < 4; i += 1) {
    const settlement = await AgentSettlement.create({
      supplier: supplier._id, agent: agents[0]._id, amount: 10,
      method: bookcarsTypes.AgentSettlementMethod.BankTransfer,
      confirmedAt: new Date(Date.UTC(2026, 2, i + 1)),
    } as any)
    ids.settlements.push(settlement._id)
  }
})

afterAll(async () => {
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await AgentSettlement.deleteMany({ _id: { $in: ids.settlements } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Agent.deleteMany({ _id: { $in: ids.agents } })
  await ReminderFiring.deleteMany({ _id: { $in: ids.firings } })
  await Reminder.deleteMany({ _id: { $in: ids.reminders } })
  await Fine.deleteMany({ _id: { $in: ids.fines } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R28 #6 bounded lists', () => {
  test('fines: default page bounded, total truthful, newest first, status filter in query', async () => {
    const page1 = await get('/api/fines?page=1&size=3')
    expect(page1.status).toBe(200)
    expect(page1.body.total).toBe(7)
    expect(page1.body.page).toBe(1)
    expect(page1.body.size).toBe(3)
    expect(page1.body.rows).toHaveLength(3)
    expect(page1.body.rows[0].reference).toBe('R28-FINE-6')
    const page3 = await get('/api/fines?page=3&size=3')
    expect(page3.body.rows).toHaveLength(1)
    expect(page3.body.rows[0].reference).toBe('R28-FINE-0')
    const seen = [...page1.body.rows, ...(await get('/api/fines?page=2&size=3')).body.rows, ...page3.body.rows]
      .map((row: any) => row._id)
    expect(new Set(seen).size).toBe(7)
    const paid = await get('/api/fines?status=paid')
    expect(paid.body.total).toBe(2)
    expect(paid.body.rows.every((row: any) => row.status === 'paid')).toBe(true)
    expect((await get('/api/fines?status=nope')).status).toBe(400)
    expect((await get('/api/fines?page=0')).status).toBe(400)
    expect((await get('/api/fines?size=5000')).status).toBe(400)
    // No params still bounded (default page), never the whole history shape.
    const bare = await get('/api/fines')
    expect(bare.body.rows.length).toBeLessThanOrEqual(50)
    expect(bare.body.total).toBe(7)
  })

  test('reminders: bounded page, active/category filters, firings bounded', async () => {
    const page1 = await get('/api/reminders?page=1&size=4')
    expect(page1.status).toBe(200)
    expect(page1.body.total).toBe(6)
    expect(page1.body.rows).toHaveLength(4)
    expect(page1.body.rows[0].title).toBe('R28 reminder 0')
    const page2 = await get('/api/reminders?page=2&size=4')
    expect(page2.body.rows).toHaveLength(2)
    const active = await get('/api/reminders?active=true')
    expect(active.body.total).toBe(5)
    const rent = await get('/api/reminders?category=rent')
    expect(rent.body.total).toBe(3)
    expect((await get('/api/reminders?active=maybe')).status).toBe(400)
    expect((await get('/api/reminders?category=nope')).status).toBe(400)

    const reminderId = ids.reminders[0].toString()
    const firings = await get(`/api/reminders/${reminderId}/firings?page=2&size=3`)
    expect(firings.status).toBe(200)
    expect(firings.body.total).toBe(4)
    expect(firings.body.rows).toHaveLength(1)
  })

  test('agents: bounded page with batched figures, keyword/active filters, settlements bounded', async () => {
    const page1 = await get('/api/agents?page=1&size=2')
    expect(page1.status).toBe(200)
    expect(page1.body.total).toBe(5)
    expect(page1.body.rows).toHaveLength(2)
    const [a, b] = page1.body.rows
    // Agent A: 100 accrued/payable, 40 settled, 60 due.
    expect(a).toMatchObject({ accrued: 100, payable: 100, settled: 40, due: 60, rentalBrought: 1000 })
    // Agent B: accrued on an unpaid booking, nothing payable.
    expect(b).toMatchObject({ accrued: 100, payable: 0, settled: 0, due: 0 })
    const keyword = await get('/api/agents?keyword=Agent%20C')
    expect(keyword.body.total).toBe(1)
    expect(keyword.body.rows[0].name).toBe('R28 Agent C')
    // Arabic-Indic digit keyword finds the ASCII-stored phone.
    const byPhone = await get(`/api/agents?keyword=${encodeURIComponent('٠٦٦١٠٠٠٠٠٣')}`)
    expect(byPhone.body.total).toBe(1)
    expect(byPhone.body.rows[0].name).toBe('R28 Agent D')
    const active = await get('/api/agents?active=true')
    expect(active.body.total).toBe(4)
    expect((await get('/api/agents?active=maybe')).status).toBe(400)

    const detail = await get(`/api/agents/${agents[0]._id.toString()}?page=2&size=3`)
    expect(detail.status).toBe(200)
    expect(detail.body.settlementsTotal).toBe(4)
    expect(detail.body.settlements).toHaveLength(1)
    expect(detail.body.settlementsPage).toBe(2)
    expect(detail.body.due).toBe(60)
  })

  test('agent figures batch: same numbers as per-agent, flat query count', async () => {
    const batch = await getAgentFiguresBatch(agents)
    for (const agent of agents) {
      const single = await getAgentFigures(supplier._id, agent._id)
      expect(batch.get(agent._id.toString())).toEqual(single)
    }
    const bookingFind = jest.spyOn(Booking, 'find')
    const settlementAggregate = jest.spyOn(AgentSettlement, 'aggregate')
    try {
      await getAgentFiguresBatch([agents[0]])
      const oneAgent = { bookings: bookingFind.mock.calls.length, settlements: settlementAggregate.mock.calls.length }
      bookingFind.mockClear()
      settlementAggregate.mockClear()
      await getAgentFiguresBatch(agents)
      expect(bookingFind.mock.calls.length).toBe(oneAgent.bookings)
      expect(settlementAggregate.mock.calls.length).toBe(oneAgent.settlements)
      expect(oneAgent.bookings).toBe(1)
      expect(oneAgent.settlements).toBe(1)
    } finally {
      bookingFind.mockRestore()
      settlementAggregate.mockRestore()
    }
  })
})

describe('R28 #7 Arabic-Indic phone digits', () => {
  test('unit: plausible + normalised in backend validation (admin/frontend mirrors in opfix27b/e2eA suites)', () => {
    expect(isPlausiblePhone(ARABIC_PHONE)).toBe(true)
    expect(isPlausiblePhone(EXTENDED_PHONE)).toBe(true)
    expect(normalizePhone(ARABIC_PHONE)).toBe('0612345678')
    expect(isPlausiblePhone('٠٦١٢٣')).toBe(false) // too short stays refused
    const leg = parseDeliveryLeg('delivery', { requested: true, address: 'Rue Test 1', phone: ARABIC_PHONE, fee: 0 })
    expect(leg.ok && leg.leg.phone).toBe('0612345678')
  })

  test('client create with Arabic-Indic phone stores ASCII and is found by either form', async () => {
    const fullName = `GA R28 Arabic Phone ${suffix}`
    const res = await appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, ownerToken).send({
      fullName,
      phone: ARABIC_PHONE,
      type: bookcarsTypes.UserType.User,
      birthDate: new Date('1990-01-01'),
      language: 'ar',
    })
    expect(res.status).toBe(200)
    const created = await User.findOne({ fullName }).lean() as any
    expect(created).not.toBeNull()
    ids.users.push(created._id)
    expect(created.phone).toBe('0612345678')
    expect(created.whatsappNumber).toBe('+212612345678')
    for (const keyword of ['0612345678', ARABIC_PHONE]) {
      const search = await appRequest(app)
        .post(`/api/users/1/10/?s=${encodeURIComponent(keyword)}`)
        .set(env.X_ACCESS_TOKEN, ownerToken)
        .send({ types: [bookcarsTypes.RecordType.User], supplier: supplier._id.toString(), bookableOnly: true })
      expect(search.status).toBe(200)
      const rows = search.body[0].resultData as any[]
      expect(rows.some((row) => row._id === created._id.toString())).toBe(true)
    }
    // Invalid length in Arabic digits still refused.
    const bad = await appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, ownerToken).send({
      fullName: `GA R28 Bad Phone ${suffix}`,
      phone: '٠٦١٢٣',
      type: bookcarsTypes.UserType.User,
      language: 'ar',
    })
    expect(bad.status).toBe(400)
  })

  test('agent create with Arabic-Indic phone stores ASCII', async () => {
    const res = await appRequest(app).post('/api/agents').set(env.X_ACCESS_TOKEN, ownerToken).send({
      name: `R28 Arabic Agent ${suffix}`,
      phone: EXTENDED_PHONE,
      type: bookcarsTypes.AgentType.Other,
      commissionMode: bookcarsTypes.CommissionMode.Percent,
      commissionValue: 5,
      active: true,
    })
    expect(res.status).toBe(201)
    expect(res.body.phone).toBe('0612345678')
    ids.agents.push(new mongoose.Types.ObjectId(res.body._id))
  })
})

describe('R28 #8 Spanish PDF labels', () => {
  test('locale resolution + recap lines', () => {
    expect(resolvePdfLocale('es')).toBe('es')
    expect(resolvePdfLocale('es-ES')).toBe('es')
    expect(resolvePdfLocale('fr')).toBe('fr')
    expect(resolvePdfLocale('de')).toBe('fr')
    const recap = buildDocumentRecap({ subtotal: 1000, taxAmount: 200, taxRate: 20, total: 1200, days: 2, dailyRate: 500 })
    const es = documentRecapLines(recap, 'MAD', 'es').join('\n')
    expect(es).toContain('Resumen:')
    expect(es).toContain('Total sin IVA (HT): 1000.00 MAD')
    expect(es).toContain('Total con IVA (TTC): 1200.00 MAD')
    const fr = documentRecapLines(recap, 'MAD', 'fr').join('\n')
    expect(fr).toContain('Recapitulatif:')
    expect(fr).toContain('Total TTC: 1200.00 MAD')
  })

  test('es invoice/devis, cash, car and report PDFs print Spanish labels, not French', async () => {
    const esSupplier = { fullName: 'Agencia Prueba', city: 'Tánger', phone: '0661000000', language: 'es' }
    const invoicePdf = await renderInvoicePdf({
      invoice: {
        number: 'FAC-ES-1', status: 'issued', currency: 'MAD',
        subtotal: 900, taxAmount: 180, taxRate: 20, total: 1080, paidAmount: 1080,
        issuedAt: new Date('2026-12-29T10:00:00Z'),
      },
      supplier: esSupplier,
      booking: {
        reference: 'GA-ES-1',
        driver: { fullName: 'Cliente Prueba' },
        car: { name: 'Dacia Logan', licensePlate: '12345-A-40' },
      },
    })
    const invoiceText = extractLatinPdfText(invoicePdf)
    expect(invoiceText).toContain('Número de factura')
    expect(invoiceText).toContain('Agencia')
    expect(invoiceText).toContain('Importe recibido')
    expect(invoiceText).not.toContain('Numero de facture')

    const quotePdf = await renderInvoicePdf({
      kind: 'quote',
      invoice: {
        number: 'DV-ES-1', status: 'sent', currency: 'MAD',
        subtotal: 600, taxAmount: 0, taxRate: null, total: 600,
        issuedAt: new Date('2026-12-29T10:00:00Z'),
      },
      supplier: esSupplier,
      clientName: 'Cliente Prueba',
      carLabel: 'Renault Clio',
      days: 2,
      dailyRate: 300,
    })
    const quoteText = extractLatinPdfText(quotePdf)
    expect(quoteText).toContain('PRESUPUESTO')
    expect(quoteText).toContain('Resumen:')

    const cashPdf = await renderCashSessionPdf({
      supplier: esSupplier,
      sessionShortId: 'abcd1234',
      account: 'cash',
      currency: 'MAD',
      openedAt: new Date('2026-12-29T08:00:00Z'),
      openedByName: 'Operador',
      openingBalance: 100,
      status: 'closed',
      closedAt: new Date('2026-12-29T18:00:00Z'),
      closedByName: 'Operador',
      expectedClosingBalance: 600,
      countedClosingBalance: 600,
      discrepancy: 0,
      confirmedIn: 500,
      confirmedInCount: 1,
      confirmedOut: 0,
      confirmedOutCount: 0,
      pendingIn: 0,
      pendingOut: 0,
      pendingCount: 0,
      movements: [],
      generatedAt: new Date('2026-12-29T18:05:00Z'),
    } as any)
    const cashText = extractLatinPdfText(cashPdf)
    expect(cashText).toContain('Informe de cierre de caja')
    expect(cashText).toContain('Agencia')

    const carPdf = await renderCarPdf({
      supplier: esSupplier,
      car: { name: 'Dacia Logan', licensePlate: '12345-A-40' },
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-29T00:00:00Z'),
      currency: 'MAD',
      metricDictionaryVersion: '1',
      figures: {
        contractAmount: 1000, collected: 1000, remaining: 0, expenses: 0,
        netCollected: 1000, bookingsCount: 1, occupancyPct: 50,
      },
      bookings: [],
      expenses: [],
    } as any)
    const carText = extractLatinPdfText(carPdf)
    expect(carText).toContain('Informe por vehículo')
    expect(carText).toContain('Reservas')

    const reportPdf = await renderReportSummaryPdf({
      metricDictionaryVersion: '1',
      currency: 'MAD',
      timezone: 'Africa/Casablanca',
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-29T00:00:00Z'),
      metrics: { revenueCollectedTrue: 1000, contracts: 2, bookedVehicleDays: 4 },
      bestClients: [{ name: 'Cliente Prueba', collected: 1000, contracts: 2 }],
      language: 'es',
    })
    const reportText = extractLatinPdfText(reportPdf)
    expect(reportText).toContain('Informe de periodo')
    expect(reportText).toContain('Ingresos cobrados')
    expect(reportText).toContain('Mejores clientes')
    expect(reportText).not.toContain('Recettes encaissees')
  })
})
