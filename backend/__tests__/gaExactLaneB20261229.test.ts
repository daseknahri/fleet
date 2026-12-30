import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Exact-copy lane B (29 Dec 2026): Vehicles + Clients in the plain
// operator shape — search + filter + one Add, card grammar (title +
// status chip, label/value pairs, 4 angle photos, big money, one
// contained primary), short forms (<=8 visible fields), depth behind
// More/Identity folds. Original code/copy only; payloads unchanged.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('lane B: vehicle list card grammar', () => {
  const list = read('admin/src/components/CarList.tsx')

  test('status chip, pairs, angle strip, one Edit primary', () => {
    expect(list).toContain('car-status-chip')
    expect(list).toContain('car-pairs')
    expect(list).toContain('car-angles')
    expect(list).toContain('carPhotoSlotLabel')
    expect(list).toContain('car-card-foot')
    // marketplace rows gone from the operator list
    expect(list).not.toContain('RatingIcon')
    expect(list).not.toContain('CO2MinIcon')
    expect(list).not.toContain('SupplierBadge')
    // extras prices only inside a booking, where they decide
    expect(list).toContain('{booking && (')
    // empty state = one sentence + one CTA
    expect(list).toContain('empty-list-cta')
  })

  test('cars filters trimmed to operator questions', () => {
    const cars = read('admin/src/pages/Cars.tsx')
    for (const gone of ['CarRatingFilter', 'CarRangeFilter', 'CarMultimediaFilter', 'CarSeatsFilter', 'CarSpecsFilter', 'MileageFilter', 'FuelPolicyFilter']) {
      expect(cars).not.toContain(gone)
    }
    for (const kept of ['FleetStatusFilter', 'AvailabilityFilter', 'CarTypeFilter', 'GearboxFilter', 'DepositFilter']) {
      expect(cars).toContain(kept)
    }
    // trimmed payload defaults are stable module constants (no refetch loop)
    expect(cars).toContain('const ALL_MILEAGE')
    expect(cars).toContain('mileage={ALL_MILEAGE}')
  })

  test('car detail: chip, angles, pairs, no extras list', () => {
    const car = read('admin/src/pages/Car.tsx')
    expect(car).toContain('car-status-chip')
    expect(car).toContain('car-angles')
    expect(car).toContain('car-pairs')
    expect(car).not.toContain('extras-list')
    expect(car).not.toContain('SupplierLogo')
    expect(car.match(/variant="contained"/g)).toHaveLength(1)
  })
})

describe('lane B: vehicle short form (create + update)', () => {
  test.each(['admin/src/pages/CreateCar.tsx', 'admin/src/pages/UpdateCar.tsx'])(
    '%s: 8 visible fields, depth in More, rating/CO2 removed',
    (page) => {
      const ui = read(page)
      const more = ui.indexOf('strings.CAR_MORE_OPTIONAL')
      expect(more).toBeGreaterThan(-1)
      // visible short form before the fold
      for (const marker of ['strings.MAKE', 'strings.MODEL', 'strings.YEAR', 'strings.LICENSE_PLATE', 'strings.CAR_TYPE', 'strings.LOCATIONS', 'strings.DAILY_PRICE', 'csStrings.DEPOSIT']) {
        const i = ui.indexOf(marker)
        expect(i).toBeGreaterThan(-1)
        expect(i).toBeLessThan(more)
      }
      // folded with defaults / auto value
      for (const marker of ['strings.NAME', 'strings.MINIMUM_AGE', 'strings.CAR_RANGE', 'strings.AVAILABLE', 'csStrings.FLEET_STATUS', 'strings.MULTIMEDIA', 'strings.TANK_CAPACITY']) {
        expect(ui.indexOf(marker)).toBeGreaterThan(more)
      }
      // marketplace fields removed, payload keys untouched
      expect(ui).not.toContain('label={strings.RATING}')
      expect(ui).not.toContain('label={strings.CO2}')
      // fold opens on folded errors; one contained primary (submit)
      expect(ui).toContain('errors.name')
      expect(ui).toContain('errors.minimumAge')
    },
  )

  test('create derives the name from make/model/year until edited', () => {
    const ui = read('admin/src/pages/CreateCar.tsx')
    expect(ui).toContain('nameEdited')
    expect(ui).toContain("setValue('name', autoName)")
    expect(read('admin/src/lang/cars.ts').match(/AGENCY:/g)).toHaveLength(4)
    expect(read('admin/src/lang/cars.ts').match(/LOCATIONS:/g)).toHaveLength(4)
  })
})

describe('lane B: clients list + detail card', () => {
  test('client mode drops email/type, mobile keeps card row, balance big', () => {
    const list = read('admin/src/components/UserList.tsx')
    expect(list).toContain("column.field === 'email'")
    expect(list).toContain("const keep = ['fullName', 'clientStatus', 'balanceDue', 'action']")
    expect(list).toContain('client-balance-big')
  })

  test('client detail: status chip, whatsapp, big balance, Edit primary', () => {
    const user = read('admin/src/pages/User.tsx')
    expect(user).toContain('client-status-chip')
    expect(user).toContain('user.whatsappNumber')
    expect(user).toContain('client-balance-big')
    expect(user).toContain('variant="contained" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/update-user?u=${user._id}`)}')
  })
})

describe('lane B: client short forms', () => {
  test('create: name/email/phone/whatsapp/birth visible, depth folded', () => {
    const ui = read('admin/src/pages/CreateUser.tsx')
    const more = ui.indexOf('id="create-client-more"')
    const identity = ui.indexOf('id="create-client-identity"')
    for (const marker of ['commonStrings.FULL_NAME', 'commonStrings.EMAIL', 'commonStrings.PHONE', 'commonStrings.WHATSAPP_CLIENT', 'commonStrings.BIRTH_DATE']) {
      const i = ui.indexOf(marker)
      expect(i).toBeGreaterThan(-1)
      expect(i).toBeLessThan(more)
    }
    // client type inside More, licence + paper scan inside Identity
    expect(ui.indexOf('commonStrings.CLIENT_TYPE')).toBeGreaterThan(more)
    expect(ui.indexOf('<DriverLicense')).toBeGreaterThan(identity)
    expect(ui.indexOf('<PaperScanReview')).toBeGreaterThan(identity)
  })

  test('update: same visible set, identity + more folds, one primary', () => {
    const ui = read('admin/src/pages/UpdateUser.tsx')
    const identity = ui.indexOf('id="update-client-identity"')
    const more = ui.indexOf('id="update-client-more"')
    expect(identity).toBeGreaterThan(-1)
    expect(more).toBeGreaterThan(identity)
    for (const marker of ['commonStrings.FULL_NAME', 'commonStrings.PHONE', 'commonStrings.WHATSAPP_CLIENT', 'commonStrings.BIRTH_DATE']) {
      expect(ui.indexOf(marker)).toBeLessThan(identity)
    }
    expect(ui.indexOf('<ClientDocuments')).toBeGreaterThan(identity)
    expect(ui.indexOf('<ClientDocuments')).toBeLessThan(more)
    expect(ui.indexOf('commonStrings.LOCATION')).toBeGreaterThan(more)
    // Save is the only contained button in the form actions
    expect(ui.match(/variant="contained"/g)).toHaveLength(1)
  })
})
