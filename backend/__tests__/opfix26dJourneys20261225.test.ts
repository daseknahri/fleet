import { jest } from '@jest/globals'
import fs from 'fs'
import path from 'path'
import * as bookcarsTypes from ':bookcars-types'
import {
  eligibilityWarnings,
  handoverNeedsStaffConfirmation,
  inspectionTransition,
  isBookingOverdue,
  validateInspectionFields,
} from '../src/utils/contractLifecycle'
import { clampDeposit, defaultDeposit } from '../src/utils/depositDefaults'
import {
  buildInsuranceSnapshot,
  damageChargePlan,
  damageLiability,
  depositFranchiseSplit,
} from '../src/utils/ownerControls'
import { computeReservationMoney } from '../src/utils/reservationMoney'
import { buildInvoiceLines, invoiceReconciles } from '../src/utils/invoiceLines'
import { renderInvoicePdf } from '../src/utils/invoicePdf'
import { renderPrintContractPdf } from '../src/utils/printContractPdf'
import {
  applyRestore,
  applyTrash,
  isInProgressLifecycle,
  isTrashed,
  isValidTrashReason,
  liveBookingTrashFilter,
  TrashableDocument,
} from '../src/utils/trash'
import { escapeCsvCell } from '../src/utils/csv'
import {
  createInspectionUploadToken,
  newInspectionUploadNonce,
  parseInspectionUploadToken,
} from '../src/utils/inspectionUploadToken'
import { commercialConfigFromEnv } from '../src/utils/commercial'
import {
  persistLanguageChoice,
  resolveStoredLanguage,
} from '../../admin/src/utils/languagePersistence'
import {
  persistLanguageChoice as persistFrontendLanguage,
  resolveStoredLanguage as resolveFrontendLanguage,
} from '../../frontend/src/utils/languagePersistence'
import { resolveAboutIdentity } from '../../admin/src/utils/aboutIdentity'
import { resolveAboutIdentity as resolveFrontendAboutIdentity } from '../../frontend/src/utils/aboutIdentity'

/**
 * OpFix26 lane D (25 Dec 2026) — disposable operator journeys.
 *
 * The operator test (operator-test-2026-12-25.md) could not safely
 * create/edit/delete, record payment, complete a return, upload via
 * QR, generate PDFs, issue an invoice, export CSV, switch language
 * or sign out against prod data. These journeys drive the same
 * service-layer rules those screens call, with in-memory disposable
 * fixtures only — no database, no prod, no network. What they do
 * NOT prove is listed in ga-finish/opfix26-d-journeys.md (signed-in
 * browser walk, Mongo-backed controllers, real upload storage).
 */

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const readRoot = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

describe('OpFix26 D journey 1 - create, confirm, pay, pickup', () => {
  it('deposit and insurance snapshot come from the car config, bounded', () => {
    // 300 MAD/day car, deposit left blank at create: 5x = 1,500.
    expect(defaultDeposit(300)).toBe(1500)
    expect(clampDeposit(1500)).toBe(1500)
    expect(clampDeposit(0)).toBe(0) // deposit-free stays deposit-free
    expect(clampDeposit(50000)).toBe(5000) // stored override never taken raw

    const snapshot = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000, deposit: 1500 },
      {},
    )
    expect(snapshot.liabilityCap).toBe(5000)
    expect(snapshot.depositAmount).toBe(1500)
    expect(snapshot.depositBelowFranchise).toBe(true)
  })

  it('eligibility warns under-age and licence expiry, exact birthday passes', () => {
    const pickup = new Date('2026-12-25T10:00:00Z')
    const retour = new Date('2026-12-28T10:00:00Z')
    // 23rd birthday ON pickup day: no warning (calendar age, not
    // a 365.25-day approximation that calls some 23-year-olds 22).
    expect(eligibilityWarnings(
      { birthDate: '2000-03-01', licenseExpiry: '2030-01-01' },
      23,
      new Date('2023-03-04T10:00:00Z'),
      new Date('2023-03-01T10:00:00Z'),
    )).toEqual([])
    const young = eligibilityWarnings(
      { birthDate: '2006-06-01', licenseExpiry: '2026-12-27' },
      23,
      retour,
      pickup,
    )
    expect(young).toHaveLength(2)
    expect(young[0]).toContain('under the minimum 23')
    expect(young[1]).toContain('licence expires')
  })

  it('handover gate: website draft and unpaid bookings cannot take the car', () => {
    // Paid website booking stays Draft until staff confirm (18 Dec ruling).
    expect(handoverNeedsStaffConfirmation('website', bookcarsTypes.ContractLifecycle.Draft)).toBe(true)
    expect(handoverNeedsStaffConfirmation('website', bookcarsTypes.ContractLifecycle.Confirmed)).toBe(false)
    expect(handoverNeedsStaffConfirmation('whatsapp', bookcarsTypes.ContractLifecycle.Draft)).toBe(false)

    const handover = bookcarsTypes.InspectionType.Handover
    // Unpaid (paymentConfirmed false) never hands over, any status.
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Confirmed, handover, bookcarsTypes.BookingStatus.Pending, false)).toBeNull()
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Draft, handover, bookcarsTypes.BookingStatus.Paid, false)).toBeNull()
    // Paid + confirmed hands over exactly once.
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Confirmed, handover, bookcarsTypes.BookingStatus.Paid, true))
      .toBe(bookcarsTypes.ContractLifecycle.Active)
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Active, handover, bookcarsTypes.BookingStatus.Paid, true)).toBeNull()
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Confirmed, handover, bookcarsTypes.BookingStatus.Cancelled, true)).toBeNull()
  })

  it('pickup inspection requires readings and proof, rejects unsafe files', () => {
    const ok = validateInspectionFields({
      occurredAt: '2026-12-25T10:05:00Z',
      odometer: 84210,
      fuelLevel: 75,
      condition: 'Clean, no damage',
      videoFiles: ['handover-sortie.mp4'],
    }, bookcarsTypes.InspectionType.Handover)
    expect(ok.ok).toBe(true)

    // Blank handover (the mobile-test failure) is refused.
    expect(validateInspectionFields({ videoFiles: ['v.mp4'] }, bookcarsTypes.InspectionType.Handover).ok).toBe(false)
    // Explicit video-only mode: photos alone do not pass. (No mode
    // set anywhere grandfathers photo-only legs by design.)
    const photosOnly = validateInspectionFields({
      odometer: 84210, fuelLevel: 75, photoFiles: ['front.jpg'],
    }, bookcarsTypes.InspectionType.Handover, {
      mode: bookcarsTypes.InspectionProofMode.VideoOnly, source: 'agency', explicit: true,
    })
    expect(photosOnly.ok).toBe(false)
    // Path traversal in a proof filename is refused.
    expect(validateInspectionFields({
      odometer: 84210, fuelLevel: 75, videoFiles: ['../secret.mp4'],
    }, bookcarsTypes.InspectionType.Handover).ok).toBe(false)
    expect(validateInspectionFields({
      odometer: 84210, fuelLevel: 140, videoFiles: ['v.mp4'],
    }, bookcarsTypes.InspectionType.Handover).ok).toBe(false)
  })
})

describe('OpFix26 D journey 2 - return, damage, deposit settlement, complete', () => {
  it('return moves Active to ReturnReview, overdue is explicit', () => {
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.InspectionType.Return))
      .toBe(bookcarsTypes.ContractLifecycle.ReturnReview)
    expect(inspectionTransition(bookcarsTypes.ContractLifecycle.Confirmed, bookcarsTypes.InspectionType.Return)).toBeNull()

    const due = new Date('2026-12-28T10:00:00Z')
    expect(isBookingOverdue({ lifecycle: bookcarsTypes.ContractLifecycle.Active, to: due }, new Date('2026-12-28T12:00:00Z'))).toBe(true)
    expect(isBookingOverdue({ lifecycle: bookcarsTypes.ContractLifecycle.ReturnReview, to: due }, new Date('2026-12-28T12:00:00Z'))).toBe(false)
    expect(isBookingOverdue({ lifecycle: bookcarsTypes.ContractLifecycle.Active, to: due }, new Date('2026-12-28T09:00:00Z'))).toBe(false)
    // Return leg requires the arrival odometer.
    expect(validateInspectionFields({ videoFiles: ['retour.mp4'] }, bookcarsTypes.InspectionType.Return).ok).toBe(false)
    expect(validateInspectionFields({ odometer: 84900, videoFiles: ['retour.mp4'] }, bookcarsTypes.InspectionType.Return).ok).toBe(true)
  })

  it('damage devis caps at franchise, deposit keeps only what is held', () => {
    const snapshot = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000, deposit: 1500 },
      {},
    )
    // Devis 8,000 -> client share capped at the 5,000 franchise.
    expect(damageLiability(8000, false, snapshot)).toBe(5000)
    // Excluded damage stays the full devis; RC-only has no cap.
    expect(damageLiability(8000, true, snapshot)).toBe(8000)
    const rcOnly = buildInsuranceSnapshot({ insuranceType: bookcarsTypes.CarInsuranceType.RcOnly, deposit: 1500 }, {})
    expect(damageLiability(8000, false, rcOnly)).toBe(8000)
    expect(damageChargePlan(5000, false)).toEqual({ create: true, amount: 5000 })
    expect(damageChargePlan(5000, true).create).toBe(false) // never double-charge
    expect(depositFranchiseSplit(1500, 5000)).toEqual({
      keptFromDeposit: 1500, stillOwedByClient: 3500, depositReturned: 0,
    })

    // Full closing equation: rent 900 paid, approved charges
    // 5,000 damage + 120 fuel, deposit held 1,500.
    const closing = computeReservationMoney({
      actualRent: 900, approvedCharges: 5120, paidRent: 900, chargeCashPaid: 0, depositHeld: 1500,
    })
    expect(closing.totalDue).toBe(6020)
    expect(closing.keptFromDeposit).toBe(1500) // never more than held
    expect(closing.depositReturned).toBe(0)
    expect(closing.collectMore).toBe(3620)
    expect(closing.overpaid).toBe(0)

    // Client pays the rest in cash: completion now balances exactly.
    const settled = computeReservationMoney({
      actualRent: 900, approvedCharges: 5120, paidRent: 900, chargeCashPaid: 3620, depositHeld: 1500,
    })
    expect(settled.collectMore).toBe(0)
    expect(settled.keptFromDeposit + settled.depositReturned).toBe(1500)
  })

  it('early return overpay offsets charges first, deposit returned whole', () => {
    const money = computeReservationMoney({
      actualRent: 600, approvedCharges: 200, paidRent: 900, chargeCashPaid: 0, depositHeld: 1500,
    })
    expect(money.rentOverpayOffset).toBe(200)
    expect(money.keptFromDeposit).toBe(0)
    expect(money.depositReturned).toBe(1500)
    expect(money.overpaid).toBe(100)
    expect(money.collectMore).toBe(0)
  })

  it('deposit is never netted against unpaid rent', () => {
    const money = computeReservationMoney({
      actualRent: 900, approvedCharges: 0, paidRent: 0, depositHeld: 1500,
    })
    expect(money.keptFromDeposit).toBe(0)
    expect(money.depositReturned).toBe(1500)
    expect(money.collectMore).toBe(900)
  })
})

describe('OpFix26 D journey 3 - invoice issue data and PDFs', () => {
  it('invoice lines reconcile: rent + approved charges, deposit is settlement', () => {
    const built = buildInvoiceLines({
      rentalTotal: 900,
      approvedCharges: [
        { id: 'c1', type: 'damage', reason: 'Damage devis (auto)', amount: 5000 },
        { id: 'c2', type: 'fuel', reason: 'Fuel shortfall', amount: 120 },
      ],
      depositKept: 1500,
      depositReturned: 0,
      rentalFrom: '2026-12-25T10:00:00Z',
      rentalTo: '2026-12-28T10:00:00Z',
    })
    expect(built.subtotal).toBe(6020)
    expect(built.approvedChargesTotal).toBe(5120)
    expect(built.lines.map((line) => line.kind)).toEqual(['rent', 'charge', 'charge', 'depositKept'])
    // Paid leg includes kept deposit: paid + receivable = total.
    expect(invoiceReconciles({ subtotal: 6020, taxAmount: 0, total: 6020, paidAmount: 6020, receivable: 0, depositKept: 1500 })).toBe(true)
    expect(invoiceReconciles({ subtotal: 6020, taxAmount: 0, total: 6020, paidAmount: 2400, receivable: 3620, depositKept: 1500 })).toBe(true)
    expect(invoiceReconciles({ subtotal: 6020, taxAmount: 0, total: 6020, paidAmount: 2400, receivable: 0 })).toBe(false)
    expect(invoiceReconciles({ subtotal: 6020, taxAmount: 0, total: 9999, paidAmount: 9999, receivable: 0 })).toBe(false)
  })

  it('invoice PDF and contract PDF render from journey data', async () => {
    const invoicePdf = await renderInvoicePdf({
      invoice: {
        number: 'FAC-TEST-1', status: 'issued', currency: 'MAD',
        subtotal: 6020, taxAmount: 0, total: 6020, paidAmount: 6020,
        paymentStatus: 'paid', issuedAt: new Date('2026-12-28T12:00:00Z'),
      },
      supplier: { fullName: 'Disposable Test Agency', city: 'Tanger' },
      booking: {
        reference: 'GA-TEST-0001',
        driver: { fullName: 'Test Driver' },
        car: { name: 'Dacia Logan', licensePlate: '12345-A-40' },
      },
    })
    expect(invoicePdf.subarray(0, 4).toString()).toBe('%PDF')
    expect(invoicePdf.length).toBeGreaterThan(1000)

    const contractPdf = await renderPrintContractPdf({
      reference: 'GA-TEST-0001',
      generatedAt: new Date('2026-12-25T10:00:00Z'),
      status: 'confirmed',
      agency: { name: 'Disposable Test Agency', phone: '0600000000' },
      driver: { fullName: 'Test Driver', cinNumber: 'K000000', licenseNumber: '00/000' },
      car: { make: 'Dacia', model: 'Logan', year: 2023, licensePlate: '12345-A-40' },
      rental: {
        from: new Date('2026-12-25T10:00:00Z'), to: new Date('2026-12-28T10:00:00Z'),
        rentalTotal: 900, currency: 'MAD', depositAmount: 1500, depositMethod: 'cash',
        insuranceType: 'tousRisques', franchiseAmount: 5000,
      },
      qrPayload: 'GA-CONTRACT:GA-TEST-0001:test',
    })
    expect(contractPdf.subarray(0, 4).toString()).toBe('%PDF')
    expect(contractPdf.length).toBeGreaterThan(1000)
  })
})

describe('OpFix26 D journey 4 - trash and restore exact reversal', () => {
  it('trash writes only trash fields, restore clears exactly those', () => {
    const actor = '507f1f77bcf86cd799439011'
    const doc: TrashableDocument & { reference: string } = {
      reference: 'GA-TEST-0002', deletedAt: null, trashHistory: [],
    }
    expect(isValidTrashReason('ab')).toBe(false)
    expect(isValidTrashReason('duplicate entry')).toBe(true)

    applyTrash(doc, actor, 'duplicate entry', { hadPayments: true, hadInvoices: false })
    expect(isTrashed(doc)).toBe(true)
    expect(doc.reference).toBe('GA-TEST-0002')
    expect(doc.trashHistory).toHaveLength(1)
    expect(doc.trashHistory?.[0].action).toBe('trashed')
    expect(doc.trashHistory?.[0].hadPayments).toBe(true)

    applyRestore(doc, actor, 'restored by owner')
    expect(isTrashed(doc)).toBe(false)
    expect(doc.deletedAt).toBeUndefined()
    expect(doc.deletedBy).toBeUndefined()
    expect(doc.deleteReason).toBeUndefined()
    expect(doc.trashHistory).toHaveLength(2)
    expect(doc.trashHistory?.[1].action).toBe('restored')
  })

  it('in-progress contracts and live rentals block trash', () => {
    expect(isInProgressLifecycle('active')).toBe(true)
    expect(isInProgressLifecycle('returnReview')).toBe(true)
    expect(isInProgressLifecycle('completed')).toBe(false)
    const filter = liveBookingTrashFilter('car', '507f1f77bcf86cd799439011', new Date('2026-12-25T10:00:00Z'))
    expect(filter.deletedAt).toBeNull()
    expect(filter.$or).toHaveLength(2)
  })
})

describe('OpFix26 D journey 5 - CSV export rows', () => {
  it('export rows escape formulas, quotes and newlines, keep numbers numeric', () => {
    const rows = [
      ['reference', 'client', 'amount'],
      ['GA-TEST-0001', '=SUM(A1:A9)', '6020.00'],
      ['GA-TEST-0002', ' @cmd', '-12.00'],
      ['GA-TEST-0003', 'Ben "Boss" Ali, Tanger', '900.00'],
      ['GA-TEST-0004', 'line1\nline2', '+2+2'],
    ]
    const csv = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n')
    const lines = csv.split('\n')
    expect(lines[0]).toBe('"reference","client","amount"')
    // Formula cells are apostrophe-prefixed, never evaluated.
    expect(lines[1]).toContain('"\'=SUM(A1:A9)"')
    expect(lines[2]).toContain('"\' @cmd"')
    // A plain negative amount stays summable (no apostrophe).
    expect(lines[2]).toContain('"-12.00"')
    expect(lines[2]).not.toContain('\'-12.00')
    // Quotes double, commas stay inside the quoted cell.
    expect(csv).toContain('"Ben ""Boss"" Ali, Tanger"')
    expect(csv).toContain('"line1\nline2"')
    expect(csv).toContain('"\'+2+2"')
  })
})

describe('OpFix26 D journey 6 - QR upload leg isolation', () => {
  it('handover token cannot become a return token, booking or nonce', () => {
    const bookingId = '507f1f77bcf86cd799439011'
    const nonce = newInspectionUploadNonce()
    const { token } = createInspectionUploadToken(bookingId, 'handover', nonce)
    const parsed = parseInspectionUploadToken(token)
    expect(parsed?.bookingId).toBe(bookingId)
    expect(parsed?.type).toBe('handover')
    expect(parsed?.nonce).toBe(nonce)

    // Leg swap, booking swap and signature tamper all fail closed.
    expect(parseInspectionUploadToken(token.replace('.handover.', '.return.'))).toBeNull()
    expect(parseInspectionUploadToken(token.replace(bookingId, '507f1f77bcf86cd799439012'))).toBeNull()
    expect(parseInspectionUploadToken(`${token}x`)).toBeNull()
    expect(parseInspectionUploadToken('')).toBeNull()

    // Re-issuing rotates the server nonce: the old token still
    // parses, but the controller compares nonces and refuses it.
    const rotated = newInspectionUploadNonce()
    expect(rotated).not.toBe(nonce)
    expect(parsed?.nonce).not.toBe(rotated)
    expect(read('src/controllers/inspectionUploadController.ts'))
      .toContain('booking.inspectionUploadNonce !== parsed.nonce')
  })

  it('expired QR token is refused', () => {
    const nonce = newInspectionUploadNonce()
    const { token } = createInspectionUploadToken('507f1f77bcf86cd799439011', 'return', nonce)
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60 * 60 * 1000)
    try {
      expect(parseInspectionUploadToken(token)).toBeNull()
    } finally {
      nowSpy.mockRestore()
    }
    expect(parseInspectionUploadToken(token)?.type).toBe('return')
  })
})

describe('OpFix26 D journey 7 - language persistence and sign-out', () => {
  const fakeStorage = (initial: Record<string, string> = {}) => {
    const map = new Map(Object.entries(initial))
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
      removeItem: (key: string) => { map.delete(key) },
    }
  }
  const languages = ['fr', 'en', 'ar', 'es']

  it('choice persists across reload and sign-out, both apps', () => {
    for (const [persist, resolve, userKey, langKey] of [
      [persistLanguageChoice, resolveStoredLanguage, 'bc-be-user', 'bc-be-language'],
      [persistFrontendLanguage, resolveFrontendLanguage, 'bc-fe-user', 'bc-fe-language'],
    ] as const) {
      const storage = fakeStorage({ [userKey]: JSON.stringify({ _id: 'u1', language: 'fr' }) })
      persist(storage, userKey, langKey, 'ar')
      expect(resolve(storage, userKey, langKey, languages, 'fr')).toBe('ar')
      // Sign-out removes the user snapshot; the choice must remain.
      storage.removeItem(userKey)
      expect(resolve(storage, userKey, langKey, languages, 'fr')).toBe('ar')
    }
  })

  it('persisting with no signed-in user never throws', () => {
    const storage = fakeStorage()
    expect(() => persistLanguageChoice(storage, 'bc-be-user', 'bc-be-language', 'es')).not.toThrow()
    expect(resolveStoredLanguage(storage, 'bc-be-user', 'bc-be-language', languages, 'fr')).toBe('es')
  })

  it('corrupted snapshot and unknown codes fall back, never crash', () => {
    const corrupted = fakeStorage({ 'bc-be-user': '{not json', 'bc-be-language': 'en' })
    expect(resolveStoredLanguage(corrupted, 'bc-be-user', 'bc-be-language', languages, 'fr')).toBe('en')
    const unknown = fakeStorage({
      'bc-be-user': JSON.stringify({ _id: 'u1', language: 'xx' }),
      'bc-be-language': 'es',
    })
    expect(resolveStoredLanguage(unknown, 'bc-be-user', 'bc-be-language', languages, 'fr')).toBe('es')
    expect(resolveStoredLanguage(fakeStorage(), 'bc-be-user', 'bc-be-language', languages, 'fr')).toBe('fr')
  })

  it('sign-out clears the session locally first, keeps language, revokes server-side', () => {
    for (const app of ['admin', 'frontend'] as const) {
      const svc = readRoot(`${app}/src/services/UserService.ts`)
      expect(svc).toContain("'/api/sign-out'")
      expect(svc).toContain('persistLanguageChoice')
      expect(svc).toContain('resolveStoredLanguage')
      // Language is a device preference: sign-out must not wipe it.
      expect(svc).not.toContain("removeItem('bc-be-language')")
      expect(svc).not.toContain("removeItem('bc-fe-language')")
    }
    expect(read('src/routes/userRoutes.ts')).toContain('routes.route(routeNames.signout).post(signoutRateLimiter, userController.signout)')
    const controller = read('src/controllers/userController.ts')
    expect(controller).toContain('RevokedSession.updateOne')
  })
})

describe('OpFix26 D journey 8 - About identity and commercial truth', () => {
  it('About names the single configured agency, else the brand', () => {
    for (const resolve of [resolveAboutIdentity, resolveFrontendAboutIdentity]) {
      expect(resolve([{ fullName: 'Auto Service Tanger' }], 'Gestion Auto'))
        .toEqual({ name: 'Auto Service Tanger', configured: true })
      // Seed/test supplier is never presented as the agency.
      expect(resolve([{ fullName: 'GA Qualification Agency' }], 'Gestion Auto'))
        .toEqual({ name: 'Gestion Auto', configured: false })
      // Several agencies: platform brand, no invented single identity.
      expect(resolve([{ fullName: 'Agency A' }, { fullName: 'Agency B' }], 'Gestion Auto').configured).toBe(false)
      expect(resolve([], 'Gestion Auto').configured).toBe(false)
      expect(resolve(null, 'Gestion Auto').configured).toBe(false)
      expect(resolve([{ fullName: '  ' }], 'Gestion Auto').configured).toBe(false)
    }
  })

  it('About pages read configured suppliers and carry no invented claims', () => {
    for (const app of ['admin', 'frontend'] as const) {
      const page = readRoot(`${app}/src/pages/About.tsx`)
      expect(page).toContain('getAllSuppliers')
      expect(page).toContain('resolveAboutIdentity')
      const lang = readRoot(`${app}/src/lang/about.ts`)
      expect(lang).toContain('{name}')
      expect(lang).not.toContain('Premier Car Rental')
      expect(lang).not.toContain('unmatched')
      expect(lang).not.toContain('competitive rates')
      expect(lang).not.toContain('diverse selection')
    }
  })

  it('commercial prose beside the API amount is amount-free', () => {
    const commercial = readRoot('admin/src/lang/commercial.ts')
    const help = readRoot('admin/src/lang/help-texts.ts')
    expect(commercial).not.toContain('149')
    expect(help).not.toContain('149')
    expect(help).not.toContain('447')
    expect(help).toContain('HELP_SUBSCRIPTION')
    expect(readRoot('admin/src/pages/Billing.tsx')).toContain('helpStrings.HELP_SUBSCRIPTION')
  })

  it('blank subscription env never turns the founding price into 0', () => {
    expect(commercialConfigFromEnv({}).monthlyAmount).toBe(149)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_MONTHLY_MAD: '' }).monthlyAmount).toBe(149)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_MONTHLY_MAD: '  ' }).monthlyAmount).toBe(149)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_MONTHLY_MAD: '199' }).monthlyAmount).toBe(199)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_SETUP_MAD: '' }).setupAmount).toBe(0)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_SETUP_MAD: '500' }).setupAmount).toBe(500)
  })
})
