import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { computeSetupProgress } from '../../admin/src/utils/setupProgress'
import { resolveBrand } from '../../frontend/src/config/brandCore'

/**
 * GA Round 6 truth bundle (29 Dec 2026, base 53ae11f0):
 *  1. create-booking premium-caution (>5,000) Owner/Manager reason
 *     field (backend 409 already existed; the form had no door).
 *  2. BookingList chip = cashToCollect with a truthful label
 *     (getBookings attaches the shared receivable figure).
 *  3. provision stamps empty-fleet FR/EN/AR/ES; brandCore/Home
 *     serve ar/es instead of falling through to French.
 *  4. setup weak ticks: RC/IF/patente plausible fiscal numbers,
 *     stamp image file; CreateCar deposit prefill unconfirmed.
 * Pure suite + source pins; the live Arabic walk is the smoke.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const profileSnapshot = (supplier: Record<string, unknown>) => ({
  supplier: {
    fullName: 'Atlas Location SARL',
    email: 'contact@atlas-location.ma',
    phone: '0661428579',
    fiscalAddress: '12 rue des Oliviers, Tanger',
    ice: '001234567000089',
    registreCommerce: '12345',
    identifiantFiscal: '5678901',
    patente: '90123456',
    stampFile: 'stamp.png',
    whatsappNumber: '+212661428579',
    rib: '230780123456789012345678',
    ...supplier,
  },
})
const profileMissing = (supplier: Record<string, unknown>) => (
  computeSetupProgress(profileSnapshot(supplier) as never)
    .steps.find((s) => s.id === 'profile')!.missing
)

describe('R6 setup weak ticks', () => {
  test('real fiscal numbers + stamp image still tick profile done', () => {
    expect(profileMissing({})).toEqual([])
    // city suffix on RC is a real Moroccan shape, stays allowed
    expect(profileMissing({ registreCommerce: '12345 Tanger' })).toEqual([])
    expect(profileMissing({ stampFile: 'uploads/cachet-2026.jpg' })).toEqual([])
  })

  test('any-text RC/IF/patente no longer ticks', () => {
    expect(profileMissing({ registreCommerce: 'abc' })).toContain('RC')
    expect(profileMissing({ registreCommerce: 'x' })).toContain('RC')
    expect(profileMissing({ registreCommerce: '0000' })).toContain('RC')
    expect(profileMissing({ registreCommerce: '12' })).toContain('RC')
    expect(profileMissing({ identifiantFiscal: 'soon' })).toContain('IF')
    expect(profileMissing({ patente: 'n/a' })).toContain('PATENTE')
    expect(profileMissing({ patente: '111111' })).toContain('PATENTE')
  })

  test('stamp must be an image file, not any text', () => {
    expect(profileMissing({ stampFile: 'yes' })).toContain('STAMP')
    expect(profileMissing({ stampFile: 'stamp' })).toContain('STAMP')
    expect(profileMissing({ stampFile: 'test-stamp.png' })).toContain('STAMP')
    expect(profileMissing({ stampFile: 'cachet.webp' })).not.toContain('STAMP')
  })
})

describe('R6 empty-fleet ar/es', () => {
  test('brandCore resolves ar/es env and city-aware defaults', () => {
    const custom = resolveBrand({
      VITE_BC_BRAND_CITY: 'Agadir',
      VITE_BC_BRAND_EMPTY_FLEET_AR: 'قريبًا في أكادير',
      VITE_BC_BRAND_EMPTY_FLEET_ES: 'Pronto en Agadir',
    })
    expect(custom.emptyFleetAr).toBe('قريبًا في أكادير')
    expect(custom.emptyFleetEs).toBe('Pronto en Agadir')
    const fallback = resolveBrand({ VITE_BC_BRAND_CITY: 'Agadir' })
    expect(fallback.emptyFleetAr).toContain('Agadir')
    expect(fallback.emptyFleetAr).toContain('WhatsApp')
    expect(fallback.emptyFleetEs).toContain('Agadir')
    expect(fallback.emptyFleetAr).not.toBe(fallback.emptyFleetFr)
    expect(fallback.emptyFleetEs).not.toBe(fallback.emptyFleetFr)
  })

  test('provision stamps all four empty-fleet lines, args win', async () => {
    // @ts-ignore - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const base = {
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
      city: 'Agadir',
    }
    const { env } = prov.buildProvisionFiles(base, {
      jwtSecret: 'x', cookieSecret: 'y', mongoPassword: 'z',
    })
    for (const key of ['FR', 'EN', 'AR', 'ES']) {
      const line = env.split('\n').find((l: string) => l.startsWith(`VITE_BC_BRAND_EMPTY_FLEET_${key}=`))
      expect(line).toBeTruthy()
      expect(line).toContain('Agadir')
      expect(line).not.toContain('TODO')
    }
    const custom = prov.buildProvisionFiles(
      { ...base, 'empty-fleet-ar': 'نص مخصص', 'empty-fleet-es': 'Texto propio' },
      { jwtSecret: 'x', cookieSecret: 'y', mongoPassword: 'z' },
    )
    expect(custom.env).toContain('VITE_BC_BRAND_EMPTY_FLEET_AR=نص مخصص')
    expect(custom.env).toContain('VITE_BC_BRAND_EMPTY_FLEET_ES=Texto propio')
  })

  test('Home picks empty-fleet copy by visitor language', () => {
    const home = read('frontend/src/pages/Home.tsx')
    expect(home).toContain("language === 'ar' ? brand.emptyFleetAr")
    expect(home).toContain("language === 'es' ? brand.emptyFleetEs")
    expect(home).not.toContain("language === 'en' ? brand.emptyFleetEn : brand.emptyFleetFr")
  })
})

describe('R6 create-booking premium caution door', () => {
  const page = read('admin/src/pages/CreateBooking.tsx')

  test('reason field, payload attach and capped warning exist', () => {
    expect(page).toContain('data-testid="premium-caution"')
    expect(page).toContain("data-testid': 'premium-caution-reason'")
    expect(page).toContain('data-testid="premium-caution-capped"')
    expect(page).toContain('payload.depositOverride = { reason: cautionReason.trim() }')
    expect(page).toContain('effectiveCaution > 5000')
  })

  test('caution 409 reveals the reason field, never overlap', () => {
    expect(page).toContain("errorCode === 'CAUTION_OVERRIDE_REQUIRED'")
    expect(page).toContain("errorCode !== 'CAUTION_OVERRIDE_REQUIRED'")
    expect(page).toContain('setCautionConflict(true)')
  })

  test('strings exist in fr/en/ar/es', () => {
    const lang = read('admin/src/lang/create-booking.ts')
    for (const key of ['PREMIUM_CAUTION_TITLE', 'PREMIUM_CAUTION_HELP', 'PREMIUM_CAUTION_REASON', 'PREMIUM_CAUTION_CAPPED']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
  })
})

describe('R6 BookingList cashToCollect chip', () => {
  test('chip amount + label are cash-to-collect, absent = no claim', () => {
    const list = read('admin/src/components/BookingList.tsx')
    expect(list.split('BOOKING_CASH_TO_COLLECT').length - 1).toBe(2) // desktop cell + mobile card
    expect(list).toContain("typeof row.cashToCollect === 'number'")
    expect(list).not.toContain('BOOKING_RENT_DUE_UNPAID')
    const common = read('admin/src/lang/common.ts')
    expect(common.split('BOOKING_CASH_TO_COLLECT:').length - 1).toBe(4)
  })

  test('getBookings attaches the shared receivable cashToCollect', () => {
    const controller = read('backend/src/controllers/bookingController.ts')
    expect(controller).toContain('getContractReceivables(')
    expect(controller).toContain('row.cashToCollect = receivable.cashToCollect')
    // mechanic masking already strips cashToCollect server-side
    expect(read('backend/src/utils/moneyMasking.ts')).toContain("'cashToCollect'")
  })
})

describe('R6 CreateCar deposit prefill unconfirmed', () => {
  test('submit refused until edited or explicitly confirmed', () => {
    const page = read('admin/src/pages/CreateCar.tsx')
    expect(page).toContain('const [depositConfirmed, setDepositConfirmed] = useState(false)')
    expect(page).toContain('data-testid="deposit-prefill-unconfirmed"')
    expect(page).toContain("setError('deposit', { type: 'manual', message: strings.DEPOSIT_PREFILL_UNCONFIRMED })")
    const lang = read('admin/src/lang/create-car.ts')
    expect(lang.split('DEPOSIT_PREFILL_UNCONFIRMED:').length - 1).toBe(4)
    expect(lang.split('DEPOSIT_CONFIRM:').length - 1).toBe(4)
  })
})
