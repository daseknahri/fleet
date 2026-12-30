import { jest } from '@jest/globals'
import fs from 'fs'
import path from 'path'
import * as bookcarsTypes from ':bookcars-types'
import { escapeCsvCell } from '../src/utils/csv'
import {
  createInspectionUploadToken,
  newInspectionUploadNonce,
  parseInspectionUploadToken,
} from '../src/utils/inspectionUploadToken'
import {
  buildInsuranceSnapshot,
  damageChargePlan,
  damageLiability,
  depositFranchiseSplit,
} from '../src/utils/ownerControls'
import { computeReservationMoney } from '../src/utils/reservationMoney'
import { overlaps, reservesCar } from '../src/utils/bookingReservationHelper'

/**
 * OpFix27 lane D (25 Dec 2026) — the journeys opfix26-d honestly left
 * uncovered: invoice issue numbering, hard-delete purge, CSV
 * Excel-safety, QR leg isolation/expiry/revoke, return-completion
 * money edges, extension vs the next booking, no-show freeing the
 * car. Disposable in-memory fixtures + source assertions for the
 * Mongo-backed controllers — no database, no prod, no network.
 * What this still does NOT prove is listed in
 * ga-finish/opfix27-d-journeys.md.
 */

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const booking = (over: Record<string, unknown>) => over as never

describe('OpFix27 D1 - invoice issue numbering uniqueness/sequence', () => {
  it('formats PREFIX-YEAR-000001 and never truncates past 999999', async () => {
    const mod = await import('../src/utils/invoiceNumber') as {
      formatInvoiceNumber?: (prefix: string, year: number, value: number) => string
    }
    expect(typeof mod.formatInvoiceNumber).toBe('function')
    expect(mod.formatInvoiceNumber!('GA', 2026, 1)).toBe('GA-2026-000001')
    expect(mod.formatInvoiceNumber!('GA', 2026, 42)).toBe('GA-2026-000042')
    expect(mod.formatInvoiceNumber!('GA', 2027, 1000000)).toBe('GA-2027-1000000')
  })

  it('counter sequence is per supplier + year: unique, gapless, resets by year', () => {
    // In-memory mirror of Counter.findOneAndUpdate($inc, upsert) keyed
    // { supplier, name: 'invoice', year } with its unique index.
    const counters = new Map<string, number>()
    const next = (supplier: string, year: number) => {
      const key = `${supplier}|invoice|${year}`
      const value = (counters.get(key) || 0) + 1
      counters.set(key, value)
      return value
    }
    const issued = [next('agency-a', 2026), next('agency-a', 2026), next('agency-a', 2026)]
    expect(issued).toEqual([1, 2, 3])
    expect(new Set(issued).size).toBe(3)
    // Another agency starts its own sequence; a new year restarts.
    expect(next('agency-b', 2026)).toBe(1)
    expect(next('agency-a', 2027)).toBe(1)
    expect(next('agency-a', 2026)).toBe(4)
  })

  it('claim-before-counter: a double issue loser consumes no number', () => {
    const src = read('src/controllers/invoiceController.ts')
    const claim = src.indexOf('const claimed = await Invoice.findOneAndUpdate')
    const counter = src.indexOf('const counter = await Counter.findOneAndUpdate')
    expect(claim).toBeGreaterThan(-1)
    expect(counter).toBeGreaterThan(claim)
    expect(src).toContain("{ $inc: { value: 1 }, $setOnInsert: { supplier: invoice.supplier, name: 'invoice', year } }")
    // Rollback returns the counter only while it still holds this
    // call's value — a later issue never loses its number.
    expect(src).toContain('value: counterValue }')
    expect(src).toContain('{ $inc: { value: -1 } }')
  })

  it('a draft whose number is null/blank still gets numbered (never Issued-numberless)', () => {
    const src = read('src/controllers/invoiceController.ts')
    // Both the numbering update and its rollback must treat absent,
    // null and blank as unnumbered. Filtering on $exists:false alone
    // left a number:null draft claimed Issued, then unnumberable,
    // then un-rollbackable.
    const unnumbered = src.split('unnumberedInvoiceFilter').length - 1
    expect(unnumbered).toBeGreaterThanOrEqual(2) // numbered + rollback
    expect(read('src/utils/invoiceNumber.ts'))
      .toContain("{ number: { $exists: false } }, { number: null }, { number: '' }")
  })

  it('issued numbers are unique per supplier; void keeps its number', () => {
    const model = read('src/models/Invoice.ts')
    expect(model).toContain("schema.index({ supplier: 1, number: 1 }, { unique: true, partialFilterExpression: { number: { $type: 'string' } } })")
    const counterModel = read('src/models/Counter.ts')
    expect(counterModel).toContain('schema.index({ supplier: 1, name: 1, year: 1 }, { unique: true })')
    const src = read('src/controllers/invoiceController.ts')
    const voidSection = src.slice(src.indexOf('export const voidInvoice'))
    // Void snapshots/clears paid state but never unsets the number:
    // the fiscal sequence keeps the voided number, never reuses it.
    expect(voidSection).not.toContain("$unset: { number")
    expect(voidSection).not.toContain('number: undefined')
  })
})

describe('OpFix27 D2 - hard-delete purge keeps fiscal records truthfully', () => {
  it('booking purge blocks on every fiscal/linked record, incl. client credit', () => {
    const src = read('src/controllers/bookingController.ts')
    for (const code of [
      'RENTAL_PAYMENT', 'INVOICE', 'CONTRACT_CHARGE', 'QUOTE',
      'CONTRACT_SNAPSHOT', 'CONTRACT_INSPECTION', 'AGENT_SETTLEMENT',
      // OpFix27 D: these orphaned silently before.
      'CLIENT_CREDIT', 'INSPECTION_MEDIA_UPLOAD', 'RATING', 'RETURN_ALERT',
    ]) {
      // Once in the purge guard, once in the trash-warning blockers,
      // so the dialog never confirms into a 409.
      expect(src.split(`'${code}'`).length - 1).toBeGreaterThanOrEqual(2)
    }
    expect(src).toContain('ClientCredit.findOne({ $or: [{ sourceBooking: booking._id }, { appliedBooking: booking._id }] })')
    // Purge is from-trash only, reason required, validated before delete.
    expect(src).toContain('NOT_TRASHED: Booking')
    expect(src).toContain('PURGE_REASON: Purging a trashed booking')
    expect(src.indexOf('PURGE_BLOCKED_${found[1]}')).toBeLessThan(src.indexOf('await booking.deleteOne()'))
  })

  it('car purge blocks on recurring obligations (financing) too', () => {
    const src = read('src/controllers/carController.ts')
    expect(src).toContain('RecurringObligation.findOne({ car: car._id })')
    expect(src).toContain("'recurring obligations'")
    expect(src).toContain('NOT_TRASHED: Car')
    expect(src).toContain('PURGE_BLOCKED_CAR_HISTORY')
    // Warning endpoint mirrors the same guard set.
    const warning = src.slice(src.indexOf('export const getCarTrashWarning'))
    expect(warning).toContain('RecurringObligation.findOne({ car: car._id })')
  })

  it('client purge blocks on credit/quotes/ratings, not only bookings', () => {
    const src = read('src/controllers/userController.ts')
    for (const code of ['PURGE_BLOCKED_BOOKING', 'PURGE_BLOCKED_CLIENT_CREDIT', 'PURGE_BLOCKED_QUOTE', 'PURGE_BLOCKED_RATING']) {
      expect(src).toContain(code)
    }
    expect(src).toContain('ClientCredit.findOne({ client: id })')
    expect(src).toContain('NOT_TRASHED: User')
    const warning = src.slice(src.indexOf('export const getUserTrashWarning'))
    for (const code of ["'BOOKING'", "'CLIENT_CREDIT'", "'QUOTE'", "'RATING'"]) {
      expect(warning).toContain(code)
    }
  })
})

describe('OpFix27 D3 - CSV export Excel-safety', () => {
  it('formula injection: =, +, -, @ and leading whitespace/tab/CR are prefixed', () => {
    for (const cell of ['=2+5', '+2+5', '-2+5', '@SUM(A1)', '  =cmd', '\t=cmd', '\r@cmd', '=2+5+cmd|\' /C calc\'!A0']) {
      expect(escapeCsvCell(cell).startsWith('"\'')).toBe(true)
    }
    // Plain numbers stay numeric and summable in Excel.
    expect(escapeCsvCell('-12.00')).toBe('"-12.00"')
    expect(escapeCsvCell(-12.5)).toBe('"-12.5"')
    expect(escapeCsvCell('0')).toBe('"0"')
    // A phone-like +212… is text, never a formula.
    expect(escapeCsvCell('+212612345678')).toBe('"\'+212612345678"')
  })

  it('quoting: commas, quotes, newlines and Arabic/French text survive', () => {
    expect(escapeCsvCell('Yassine, dit "le mécano"')).toBe('"Yassine, dit ""le mécano"""')
    expect(escapeCsvCell('ligne1\nligne2')).toBe('"ligne1\nligne2"')
    expect(escapeCsvCell('عميل — Tanger, été')).toBe('"عميل — Tanger, été"')
    expect(escapeCsvCell(null)).toBe('""')
    expect(escapeCsvCell(undefined)).toBe('""')
  })

  it('every export document starts with exactly one UTF-8 BOM (Excel Arabic/French)', async () => {
    const mod = await import('../src/utils/csv') as {
      csvDocument?: (lines: string[]) => string
    }
    expect(typeof mod.csvDocument).toBe('function')
    const doc = mod.csvDocument!(['date,client', '"2026-12-25","عميل, été"'])
    expect(doc.charCodeAt(0)).toBe(0xfeff)
    expect(doc.split('\uFEFF')).toHaveLength(2)
    expect(doc).toContain('\r\n')
    expect(doc.endsWith('\r\n')).toBe(true)
    expect(doc).toContain('عميل, été')
    // Send sites go through the BOM helper; the payments export
    // streams (R27) and the cash journal export streams (R31),
    // both writing the shared CSV_BOM exactly once at the head
    // instead of building a csvDocument string.
    expect(read('src/controllers/reportController.ts')).toContain('csvDocument(')
    expect(read('src/controllers/cashController.ts')).toContain('write(CSV_BOM + header + CSV_EOL)')
    expect(read('src/controllers/cashController.ts')).not.toContain('csvDocument(')
    expect(read('src/controllers/rentalPaymentController.ts')).toContain('write(CSV_BOM + header + CSV_EOL)')
  })

  it('trashed columns ride every export; builder CSV carries carTrashed', () => {
    const payments = read('src/controllers/rentalPaymentController.ts')
    expect(payments).toContain('bookingTrashed,bookingDeletedAt')
    const cash = read('src/controllers/cashController.ts')
    expect(cash).toContain('bookingReference,bookingTrashed,expenseType')
    expect(cash).toContain("'trashedNet'")
    const report = read('src/controllers/reportController.ts')
    // JSON rows carry carTrashed; the CSV must not drop it.
    expect(report).toContain('carTrashed: row.carTrashed ?')
    expect(report).toContain('trashedCollected')
  })
})

describe('OpFix27 D4 - QR upload leg isolation, expiry, revoke', () => {
  const bookingId = '507f1f77bcf86cd799439011'

  it('handover token cannot become a return token (leg is signed)', () => {
    const nonce = newInspectionUploadNonce()
    const { token } = createInspectionUploadToken(bookingId, 'handover', nonce)
    const parsed = parseInspectionUploadToken(token)
    expect(parsed?.type).toBe('handover')
    expect(parsed?.bookingId).toBe(bookingId)
    expect(parsed?.nonce).toBe(nonce)
    const tamperedLeg = token.replace('.handover.', '.return.')
    expect(parseInspectionUploadToken(tamperedLeg)).toBeNull()
    const parts = token.split('.')
    const tamperedBooking = ['507f1f77bcf86cd799439012', ...parts.slice(1)].join('.')
    expect(parseInspectionUploadToken(tamperedBooking)).toBeNull()
    const tamperedNonce = [parts[0], parts[1], newInspectionUploadNonce(), parts[3], parts[4]].join('.')
    expect(parseInspectionUploadToken(tamperedNonce)).toBeNull()
  })

  it('expiry: valid inside 2h, refused after; expiry cannot be extended by editing', () => {
    const nonce = newInspectionUploadNonce()
    const { token, expiresAt } = createInspectionUploadToken(bookingId, 'return', nonce)
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(1.9 * 60 * 60 * 1000)
    const spy = jest.spyOn(Date, 'now')
    try {
      spy.mockReturnValue(expiresAt.getTime() - 1000)
      expect(parseInspectionUploadToken(token)?.type).toBe('return')
      spy.mockReturnValue(expiresAt.getTime() + 2000)
      expect(parseInspectionUploadToken(token)).toBeNull()
    } finally {
      spy.mockRestore()
    }
    const parts = token.split('.')
    const extended = [...parts.slice(0, 3), String(Number(parts[3]) + 86400), parts[4]].join('.')
    expect(parseInspectionUploadToken(extended)).toBeNull()
  })

  it('revoke/re-issue rotates the nonce: the old QR dies instantly', () => {
    const src = read('src/controllers/inspectionUploadController.ts')
    // Issue and revoke both replace the stored nonce; the public leg
    // compares the token nonce against the stored one.
    expect(src.split('inspectionUploadNonce: newInspectionUploadNonce()').length - 1).toBe(1) // revoke
    expect(src).toContain('const nonce = newInspectionUploadNonce()')
    expect(src).toContain('booking.inspectionUploadNonce !== parsed.nonce')
    const nonces = new Set(Array.from({ length: 100 }, () => newInspectionUploadNonce()))
    expect(nonces.size).toBe(100)
  })

  it('a cancelled/completed/trashed contract takes no QR upload or issue', () => {
    const src = read('src/controllers/inspectionUploadController.ts')
    // Staff issue/revoke guard + public upload guard: both must refuse
    // lifecycle Cancelled, not only status Cancelled (a contract
    // cancelled at lifecycle level can keep a Paid status).
    expect(src.split('booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled').length - 1)
      .toBeGreaterThanOrEqual(2)
    expect(src.split('booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed').length - 1)
      .toBeGreaterThanOrEqual(2)
    expect(src.split('booking.deletedAt').length - 1).toBeGreaterThanOrEqual(2)
  })
})

describe('OpFix27 D5 - return completion money edges', () => {
  const snapshot = buildInsuranceSnapshot(
    { insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000, deposit: 1500 },
    {},
  )

  it('damage above the franchise: client share is capped at the franchise', () => {
    expect(damageLiability(9000, false, snapshot)).toBe(5000)
    expect(damageLiability(3200, false, snapshot)).toBe(3200)
    // Excluded damage and RC-only stay full devis; zero franchise = 0.
    expect(damageLiability(9000, true, snapshot)).toBe(9000)
    const rc = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.RcOnly, franchiseAmount: 5000, deposit: 1500 }, {},
    )
    expect(damageLiability(9000, false, rc)).toBe(9000)
    const zero = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.ZeroFranchise, deposit: 1500 }, {},
    )
    expect(damageLiability(9000, false, zero)).toBe(0)
    expect(damageChargePlan(0, false).create).toBe(false)
  })

  it('a negative/NaN devis never becomes a negative client share', () => {
    expect(damageLiability(-4000, false, snapshot)).toBe(0)
    expect(damageLiability(-4000, true, snapshot)).toBe(0)
    expect(damageLiability(Number.NaN, false, snapshot)).toBe(0)
    expect(damageLiability(Number.POSITIVE_INFINITY, false, snapshot)).toBe(0)
  })

  it('deposit below damage: kept is capped at held, the rest is collectMore', () => {
    expect(depositFranchiseSplit(1500, 5000)).toEqual({
      keptFromDeposit: 1500, stillOwedByClient: 3500, depositReturned: 0,
    })
    const money = computeReservationMoney({
      actualRent: 900, approvedCharges: 5000, paidRent: 900, depositHeld: 1500,
    })
    expect(money.keptFromDeposit).toBe(1500)
    expect(money.depositReturned).toBe(0)
    expect(money.collectMore).toBe(3500)
    expect(money.overpaid).toBe(0)
  })

  it('deposit above damage: remainder returned, nothing more to collect', () => {
    const money = computeReservationMoney({
      actualRent: 900, approvedCharges: 1200, paidRent: 900, depositHeld: 5000,
    })
    expect(money.keptFromDeposit).toBe(1200)
    expect(money.depositReturned).toBe(3800)
    expect(money.collectMore).toBe(0)
    expect(money.overpaid).toBe(0)
  })

  it('overpaid (early return): rent overpay offsets charges first, net is refund/credit', () => {
    const money = computeReservationMoney({
      actualRent: 900, approvedCharges: 100, paidRent: 1200, depositHeld: 1000,
    })
    expect(money.rentOverpayOffset).toBe(100)
    expect(money.keptFromDeposit).toBe(0)
    expect(money.depositReturned).toBe(1000)
    expect(money.overpaid).toBe(200)
    expect(money.collectMore).toBe(0)
    // Completion refuses to close overpaid money without a recorded
    // refund/credit/keep disposition; credit is idempotent, keep is gated.
    const src = read('src/controllers/contractOperationController.ts')
    expect(src).toContain('OVERPAID_DISPOSITION_REQUIRED')
    expect(src).toContain("overpaidAction !== 'refund' && overpaidAction !== 'credit' && overpaidAction !== 'keep'")
    expect(src).toContain('overpaid-credit-${booking!._id.toString()}')
    expect(src).toContain('OVERPAID_KEEP_APPROVAL_REQUIRED')
  })

  it('collectMore and overpaid are never both positive (grid)', () => {
    for (const actualRent of [0, 300, 900]) {
      for (const approvedCharges of [0, 100, 5000]) {
        for (const paidRent of [0, 300, 1200]) {
          for (const depositHeld of [0, 1500, 5000]) {
            const m = computeReservationMoney({ actualRent, approvedCharges, paidRent, depositHeld })
            expect(m.collectMore === 0 || m.overpaid === 0).toBe(true)
            expect(m.keptFromDeposit).toBeLessThanOrEqual(depositHeld)
            expect(m.keptFromDeposit + m.depositReturned).toBe(depositHeld)
          }
        }
      }
    }
  })
})

describe('OpFix27 D6 - extension vs the next booking', () => {
  const at = (iso: string) => new Date(iso)
  const current = { from: at('2026-12-25T10:00:00Z'), to: at('2026-12-28T10:00:00Z') }
  const next = { from: at('2026-12-28T10:00:00Z'), to: at('2026-12-31T10:00:00Z') }

  it('extending exactly to the next pickup is back-to-back, not an overlap', () => {
    expect(overlaps(booking(current), booking(next))).toBe(false)
    const extendedIntoNext = { ...current, to: at('2026-12-28T10:01:00Z') }
    expect(overlaps(booking(extendedIntoNext), booking(next))).toBe(true)
    const extendedDay = { ...current, to: at('2026-12-29T10:00:00Z') }
    expect(overlaps(booking(extendedDay), booking(next))).toBe(true)
  })

  it('the next booking reserves the car; drafts/cancelled do not block extension', () => {
    const now = at('2026-12-25T09:00:00Z')
    for (const status of [
      bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.Reserved,
      bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.PaidInFull,
    ]) {
      expect(reservesCar(booking({ status }), now)).toBe(true)
    }
    expect(reservesCar(booking({ status: bookcarsTypes.BookingStatus.Cancelled }), now)).toBe(false)
    expect(reservesCar(booking({ status: bookcarsTypes.BookingStatus.Pending, lifecycle: bookcarsTypes.ContractLifecycle.Draft }), now)).toBe(false)
    expect(reservesCar(booking({ status: bookcarsTypes.BookingStatus.Pending, lifecycle: bookcarsTypes.ContractLifecycle.Confirmed }), now)).toBe(true)
  })

  it('next client wins by default: overlap needs Owner/Manager + reason, maintenance never excepted', () => {
    const src = read('src/controllers/bookingController.ts')
    expect(src).toContain('OVERLAP_EXCEPTION_FORBIDDEN: Only an agency Owner or Manager')
    expect(src).toContain('OVERLAP_EXCEPTION_REASON')
    expect(src).toContain('const overlapAllowed = overlapIsFresh || !!storedOverlapException')
    const helper = read('src/utils/bookingReservationHelper.ts')
    // Trashed/completed/cancelled contracts never block the extension.
    expect(helper).toContain('deletedAt: null')
    expect(helper).toContain('lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] }')
    // Downtime throws before the booking-conflict leg can be excepted.
    // (R10 made the exception condition multi-line; anchor on the
    // excludedIds leg, the first allowOverlapException use after
    // the downtime query.)
    expect(helper.indexOf('const excludedIds = options.allowOverlapException')).toBeGreaterThan(0)
    expect(helper.indexOf('MaintenanceWorkOrder.findOne')).toBeLessThan(helper.indexOf('const excludedIds = options.allowOverlapException'))
  })
})

describe('OpFix27 D7 - no-show cancel frees the car', () => {
  it('before no-show the booking reserves; after cancel it reserves nothing', () => {
    const now = new Date('2026-12-25T12:00:00Z')
    const before = {
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: new Date('2026-12-25T10:00:00Z'),
      to: new Date('2026-12-28T10:00:00Z'),
    }
    expect(reservesCar(booking(before), now)).toBe(true)
    const after = {
      ...before,
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
    }
    expect(reservesCar(booking(after), now)).toBe(false)
    // A fresh booking over the freed window no longer overlaps a
    // reserving contract (availability query also excludes cancelled
    // lifecycle + trashed, asserted in D6).
    const fresh = { from: new Date('2026-12-25T13:00:00Z'), to: new Date('2026-12-27T10:00:00Z') }
    expect(overlaps(booking(fresh), booking(after))).toBe(true) // dates overlap…
    expect(reservesCar(booking(after), now)).toBe(false) // …but it holds no car
  })

  it('applyNoShow flips status+lifecycle together, refunds first, 2h rule kept', () => {
    const src = read('src/controllers/bookingController.ts')
    const apply = src.slice(src.indexOf('const applyNoShowLocked'), src.indexOf('export const markNoShow'))
    expect(apply).toContain('booking.status = bookcarsTypes.BookingStatus.Cancelled')
    expect(apply).toContain('booking.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled')
    expect(apply).toContain('await saveBookingWithAvailability(booking)')
    // No-answer waits pickup+2h before cancel-now (18 Dec ruling).
    expect(src).toContain('const cancelAfter = new Date(pickupAt + 2 * 60 * 60 * 1000)')
    expect(src).toContain("'cancel-now'")
  })
})
