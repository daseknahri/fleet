import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Reservation compact UI (24 Dec 2026, Track A). Source-level
// invariants for the operator ruling: everyday first, rare
// collapsed, franchise fixed/read-only with deposit the editable
// changing amount, no capability amputated. Rendered behaviour is
// covered by tsc/build + the operator eye pass after deploy.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const update = read('admin/src/pages/UpdateBooking.tsx')
const create = read('admin/src/pages/CreateBooking.tsx')
const situation = read('admin/src/components/BookingSituationActions.tsx')
const compact = read('admin/src/components/CompactSection.tsx')

describe('reservation compact UI (24 Dec 2026)', () => {
  test('CompactSection: 44px truthful toggle, session memory, force-open, children stay mounted', () => {
    expect(compact).toContain('aria-expanded={expanded}')
    expect(compact).toContain('sessionStorage')
    expect(compact).toContain('forceOpen')
    expect(compact).toContain('hidden={!expanded}')
    const css = read('admin/src/assets/css/compact-section.css')
    expect(css).toContain('min-height: 44px')
  })

  test('detail head answers who/car/when before the form', () => {
    expect(update).toContain('data-testid="booking-summary"')
    expect(update).toContain('booking.driver.fullName')
    expect(update).toContain('booking.car.licensePlate')
    // phone/plate/amounts LTR-isolated for Arabic RTL
    expect(update).toContain('<bdi dir="ltr">')
  })

  test('detail: rare sections collapsed, active content forces open', () => {
    for (const id of ['resv-agent', 'resv-delivery', 'resv-options', 'resv-signing', 'resv-car']) {
      expect(update).toContain(`id="${id}"`)
    }
    expect(update).toContain('forceOpen={!!agentId}')
    expect(update).toContain('forceOpen={deliveryLeg.requested || collectionLeg.requested}')
    expect(update).toContain('forceOpen={!!additionalDriver}')
    // live price preview in the sticky bar
    expect(update).toContain('data-testid="booking-price-preview"')
    // contract operations card comes before situation actions
    expect(update.indexOf('<ContractOperations')).toBeLessThan(update.indexOf('<BookingSituationActions'))
    // no capability removed: amend/resend/danger zone still present
    expect(update).toContain('handleOpenAmend')
    expect(update).toContain('booking-danger-zone')
  })

  test('franchise is one read-only line; only deposit stays editable in the money area', () => {
    expect(update).toContain('CAR_MONEY_LINE')
    expect(create).toContain('CAR_MONEY_LINE')
    // deposit field visible in owner controls, franchise editing
    // inside the collapsed advanced block with the fixed note
    const depositField = situation.indexOf('label={strings.OWNER_DEPOSIT}')
    const advanced = situation.indexOf('id="resv-franchise-advanced"')
    const franchiseField = situation.indexOf('label={strings.OWNER_FRANCHISE}')
    expect(depositField).toBeGreaterThan(-1)
    expect(advanced).toBeGreaterThan(depositField)
    expect(franchiseField).toBeGreaterThan(advanced)
    expect(situation).toContain('OWNER_FRANCHISE_FIXED_NOTE')
    // capability kept: buyback + cap editing still reachable
    expect(situation).toContain('OWNER_REDUCED')
    expect(situation).toContain('OWNER_CAP')
  })

  test('situation panel: breakdown/damage/no-show collapsed until they happen', () => {
    for (const id of ['resv-breakdown', 'resv-damage', 'resv-noshow']) {
      expect(situation).toContain(`id="${id}"`)
    }
    expect(situation).toContain('forceOpen={!!damage?.recordedAt}')
    expect(situation).toContain('forceOpen={!!noShow?.calledAt || (noShowEligible && pickupReached)}')
  })

  test('create: rare collapsed, sticky live total, inline submit error', () => {
    for (const id of ['create-reserved', 'create-agent', 'create-delivery', 'create-options', 'create-discount']) {
      expect(create).toContain(`id="${id}"`)
    }
    expect(create).toContain('data-testid="create-sticky-bar"')
    expect(create).toContain('PREVIEW_TOTAL')
    expect(create).toContain('PREVIEW_HINT')
    expect(create).toContain('setSubmitError(strings.REQUIRED_FIELDS)')
    // discount reason (required) can never hide inside a closed section
    expect(create).toContain("forceOpen={discountAmount.trim() !== '' && Number(discountAmount) > 0}")
  })

  test('new i18n keys exist in all four languages', () => {
    for (const rel of ['admin/src/lang/booking.ts', 'admin/src/lang/create-booking.ts']) {
      const src = read(rel)
      for (const key of ['COMPACT_OFF', 'COMPACT_ON_COUNT', 'CAR_MONEY_LINE', 'DEPOSIT_ONLY_LINE']) {
        expect(src.split(`${key}:`).length - 1).toBe(4)
      }
    }
    const situations = read('admin/src/lang/booking-situations.ts')
    for (const key of ['OWNER_FRANCHISE_ADVANCED', 'OWNER_FRANCHISE_FIXED_NOTE']) {
      expect(situations.split(`${key}:`).length - 1).toBe(4)
    }
    // Arabic deposit wording is the settled term
    expect(read('admin/src/lang/booking.ts')).toContain('مبلغ الضمان')
  })
})
