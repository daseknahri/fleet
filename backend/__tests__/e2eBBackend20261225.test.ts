import fs from 'fs'
import path from 'path'
import { normalizeWhatsAppNumber } from '../src/utils/whatsappNumber'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// E2E lane B (25 Dec 2026) — backend API/error-path residuals after
// R20-R29: coerced types that still store/charge, duplicate races
// answering 500/400 instead of 409, invalid list filters silently
// ignored, Arabic-Indic/fullwidth digits refused where the value is
// normalised to ASCII anyway, and an app error handler that maps
// duplicate-key / unsupported-charset / malformed-URI to 500.
describe('e2e-b backend errors (red-first)', () => {
  it('WhatsApp normalisation accepts Arabic-Indic and fullwidth digits, stores ASCII', () => {
    // 0612345678 in Arabic-Indic digits
    expect(normalizeWhatsAppNumber('٠٦١٢٣٤٥٦٧٨')).toEqual({ ok: true, value: '+212612345678' })
    // +212612345678 in fullwidth digits
    expect(normalizeWhatsAppNumber('+２１２６１２３４５６７８')).toEqual({ ok: true, value: '+212612345678' })
    // Extended Arabic-Indic (Persian/Urdu shapes) 0612345678
    expect(normalizeWhatsAppNumber('۰۶۱۲۳۴۵۶۷۸')).toEqual({ ok: true, value: '+212612345678' })
    expect(normalizeWhatsAppNumber('0612345678')).toEqual({ ok: true, value: '+212612345678' })
    expect(normalizeWhatsAppNumber('abc')).toEqual({ ok: false })
  })

  it('client-credit amount is a strict JSON number with the money ceiling', () => {
    const src = read('src/controllers/clientCreditController.ts')
    expect(src).not.toContain('Number(req.body?.amount)')
    expect(src).toContain('exceedsMoneyCeiling')
  })

  it('maintenance schedule/work-order/expense/recurring payloads reject coerced types', () => {
    for (const f of [
      'src/controllers/maintenanceScheduleController.ts',
      'src/controllers/maintenanceWorkOrderController.ts',
      'src/controllers/maintenanceExpenseController.ts',
      'src/controllers/recurringObligationController.ts',
    ]) {
      const src = read(f)
      expect(src).not.toMatch(/String\(input\.title/)
      expect(src).not.toMatch(/String\(payload\.title/)
      expect(src).not.toMatch(/(?<!strict)Number\(input\./)
    }
    const recurring = read('src/controllers/recurringObligationController.ts')
    expect(recurring).not.toContain('active: payload.active !== false')
  })

  it('invalid maintenance list status filters are 400, never silently ignored', () => {
    for (const f of [
      'src/controllers/maintenanceScheduleController.ts',
      'src/controllers/maintenanceWorkOrderController.ts',
      'src/controllers/maintenanceCategoryController.ts',
    ]) {
      expect(read(f)).toContain('Invalid status filter')
    }
  })

  it('duplicate-key races answer 409 in category/approval/membership creates', () => {
    expect(read('src/controllers/maintenanceCategoryController.ts')).toContain('11000')
    expect(read('src/controllers/approvalController.ts')).toContain('11000')
    const membership = read('src/controllers/agencyMembershipController.ts')
    expect(membership).toContain('11000')
    // A DB failure is not a client 400.
    expect(membership).not.toContain("res.status(400).send('Unable to create agency membership')")
    expect(membership).not.toContain("res.status(400).send('Unable to update agency membership')")
    expect(membership).not.toContain("res.status(400).send('Unable to remove agency membership')")
  })

  it('app error handler maps duplicate/charset/URI errors to client statuses', () => {
    const app = read('src/app.ts')
    expect(app).toContain('classifyHttpError')
    const helper = read('src/utils/httpError.ts')
    expect(helper).toContain('11000')
    expect(helper).toContain('415')
  })

  it('import numbers and global search accept Arabic-Indic/fullwidth digits', () => {
    expect(read('src/utils/importWorkbook.ts')).toContain('normalizeDigits')
    expect(read('src/controllers/globalSearchController.ts')).toContain('normalizeDigits')
  })
})

import { normalizeDigits } from '../src/utils/digits'
import { classifyHttpError } from '../src/utils/httpError'
import { strictCreditAmount } from '../src/controllers/clientCreditController'
import { normalizeMaintenanceSchedulePayload } from '../src/controllers/maintenanceScheduleController'
import { normalizeMaintenanceWorkOrderPayload } from '../src/controllers/maintenanceWorkOrderController'
import { normalizeMaintenanceExpensePayload } from '../src/controllers/maintenanceExpenseController'
import { normalizeRecurringObligationPayload } from '../src/controllers/recurringObligationController'

describe('e2e-b backend errors (unit)', () => {
  it('normalizeDigits maps Arabic-Indic/extended/fullwidth, leaves text alone', () => {
    expect(normalizeDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789')
    expect(normalizeDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789')
    expect(normalizeDigits('０１２３４５６７８９')).toBe('0123456789')
    expect(normalizeDigits('GA-٢٦١٢٢٥')).toBe('GA-261225')
    expect(normalizeDigits('plain text')).toBe('plain text')
  })

  it('classifyHttpError: client faults are never 500, true faults stay 500', () => {
    expect(classifyHttpError(Object.assign(new Error('x'), { name: 'ValidationError' })).status).toBe(400)
    expect(classifyHttpError(Object.assign(new Error('x'), { name: 'CastError' })).status).toBe(400)
    expect(classifyHttpError(Object.assign(new Error('dup'), { code: 11000 })).status).toBe(409)
    expect(classifyHttpError(Object.assign(new Error('x'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' })).status).toBe(413)
    expect(classifyHttpError(Object.assign(new Error('x'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' })).status).toBe(400)
    expect(classifyHttpError(Object.assign(new Error('x'), { type: 'entity.too.large' })).status).toBe(413)
    expect(classifyHttpError(Object.assign(new Error('x'), { type: 'entity.parse.failed' })).status).toBe(400)
    expect(classifyHttpError(Object.assign(new Error('x'), { type: 'charset.unsupported' })).status).toBe(415)
    expect(classifyHttpError(Object.assign(new Error('x'), { type: 'encoding.unsupported' })).status).toBe(415)
    expect(classifyHttpError(new URIError('Failed to decode param'))).toEqual({ status: 400, kind: 'client' })
    expect(classifyHttpError(new Error('boom')).status).toBe(500)
    expect(classifyHttpError(null).status).toBe(500)
    // No internals leak through the classifier shape.
    expect(Object.keys(classifyHttpError(new Error('secret'))).sort()).toEqual(['kind', 'status'])
  })

  it('strictCreditAmount refuses coerced money types', () => {
    for (const bad of [true, [100], '100', '0x64', '', null, undefined, { value: 100 }]) {
      expect(Number.isNaN(strictCreditAmount(bad))).toBe(true)
    }
    expect(strictCreditAmount(100)).toBe(100)
    expect(strictCreditAmount(-5)).toBe(-5) // sign refused by caller check
  })

  const CAR = '64b64c2f4f1a2b3c4d5e6f70'
  it('schedule payload: coerced title/interval/date refused, valid passes', () => {
    const base = { car: CAR, title: 'Oil', type: 'oil', intervalDays: 180 } as Record<string, unknown>
    expect(normalizeMaintenanceSchedulePayload(base as never)).not.toBeNull()
    for (const bad of [
      { ...base, title: { x: 1 } }, { ...base, title: ['Oil'] }, { ...base, title: 42 },
      { ...base, intervalDays: true }, { ...base, intervalDays: '180' }, { ...base, intervalDays: [180] },
      { ...base, intervalKm: '10000' }, { ...base, lastServiceMileage: true },
      { ...base, lastServiceDate: 123 }, { ...base, nextDueDate: true },
      { ...base, note: { x: 1 } }, { ...base, category: { x: 1 } },
      { ...base, intervalDays: -1 }, { ...base, intervalDays: 999999 },
    ]) {
      expect(normalizeMaintenanceSchedulePayload(bad as never)).toBeNull()
    }
  })

  it('work-order payload: coerced title/odometer/date refused, valid passes', () => {
    const base = {
      car: CAR, title: 'Brakes', type: 'repair',
      scheduledStart: '2027-01-01T09:00:00.000Z', scheduledEnd: '2027-01-01T12:00:00.000Z',
    } as Record<string, unknown>
    expect(normalizeMaintenanceWorkOrderPayload(base as never)).not.toBeNull()
    for (const bad of [
      { ...base, title: { x: 1 } }, { ...base, vendor: 42 }, { ...base, note: ['x'] },
      { ...base, odometer: true }, { ...base, odometer: '50000' }, { ...base, odometer: -1 },
      { ...base, scheduledStart: 123 }, { ...base, scheduledEnd: false },
    ]) {
      expect(normalizeMaintenanceWorkOrderPayload(bad as never)).toBeNull()
    }
  })

  it('expense payload: coerced vendor/note/date refused, valid passes', () => {
    const base = { date: '2026-12-25T00:00:00.000Z', type: 'oil', amount: 300 } as Record<string, unknown>
    expect(normalizeMaintenanceExpensePayload(base as never)).not.toBeNull()
    for (const bad of [
      { ...base, vendor: { x: 1 } }, { ...base, note: ['x'] }, { ...base, receipt: 42 },
      { ...base, date: 123 }, { ...base, date: true }, { ...base, amount: '300' },
      { ...base, amount: -1 }, { ...base, amount: 1e15 },
    ]) {
      expect(normalizeMaintenanceExpensePayload(bad as never)).toBeNull()
    }
  })

  it('recurring payload: active string refused (never true), valid passes', () => {
    const base = {
      title: 'Insurance', kind: 'insurance', frequency: 'annual',
      amount: 4000, firstDueDate: '2027-01-01T00:00:00.000Z',
    } as Record<string, unknown>
    expect(normalizeRecurringObligationPayload(base as never)?.active).toBe(true)
    expect(normalizeRecurringObligationPayload({ ...base, active: false } as never)?.active).toBe(false)
    for (const bad of [
      { ...base, active: 'false' }, { ...base, active: 0 }, { ...base, title: { x: 1 } },
      { ...base, vendor: 42 }, { ...base, firstDueDate: 123 }, { ...base, amount: true },
    ]) {
      expect(normalizeRecurringObligationPayload(bad as never)).toBeNull()
    }
  })
})
