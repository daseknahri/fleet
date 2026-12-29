import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('local other bugs (23 Dec 2026)', () => {
  test('admin agency pickers on Agents/Reminders/Imports/quote/client create', () => {
    for (const page of ['Agents', 'Reminders', 'Imports', 'Invoices', 'CreateUser']) {
      expect(read(`admin/src/pages/${page}.tsx`)).toContain('SupplierSelectList')
    }
    expect(read('admin/src/pages/Maintenance.tsx')).toContain("isAdmin && !selected && form.car === 'agency'")
    expect(read('packages/bookcars-types/index.ts')).toContain('Selector only: platform admin naming the agency')
  })

  test('client link validated on create, assign is conditional admin-only', () => {
    const ctrl = read('backend/src/controllers/userController.ts')
    expect(ctrl).toContain('INVALID_SUPPLIER: Agency not found')
    expect(ctrl).toContain('export const assignClientAgency')
    expect(ctrl).toContain("$or: [{ supplier: null }, { supplier: { $exists: false } }]")
    expect(ctrl).toContain('CLIENT_ALREADY_LINKED')
    expect(read('admin/src/pages/UpdateUser.tsx')).toContain('assignClientAgency')
  })

  test('reminder retry is an atomic claim with lease and token mark', () => {
    const ctrl = read('backend/src/controllers/notificationDeliveryController.ts')
    expect(ctrl).toContain('findOneAndUpdate')
    expect(ctrl).toContain('DELIVERY_IN_PROGRESS')
    expect(ctrl).toContain('claimToken')
    expect(read('backend/src/models/NotificationDelivery.ts')).toContain("'sending'")
    expect(read('backend/src/utils/reminderNotify.ts')).toContain("status: 'sending'")
  })

  test('signing gate re-checked in consuming and issuing updates', () => {
    const ctrl = read('backend/src/controllers/signingController.ts')
    expect(ctrl).toContain('const signableFilter')
    expect(ctrl.match(/\.\.\.signableFilter\(\)/g)?.length).toBeGreaterThanOrEqual(2)
    expect(ctrl).toContain('!booking.lifecycle')
  })

  test('record payment statusRefresh is money truth, not save error', () => {
    const ui = read('admin/src/components/RecordPaymentDialog.tsx')
    expect(ui).toContain('payment.statusRefresh?.conflict')
    expect(ui).toContain('conflict?.conflict')
    expect(ui).toContain('savingRef')
  })

  test('location/country duplicate re-check and RHF synchronous locks', () => {
    expect(read('backend/src/controllers/countryController.ts')).toContain('duplicateCountryName')
    expect(read('backend/src/controllers/locationController.ts')).toContain('duplicateLocationName')
    for (const page of ['CreateLocation', 'CreateCountry', 'CreateUser', 'UpdateUser', 'SignIn', 'SignUp']) {
      expect(read(`admin/src/pages/${page}.tsx`)).toContain('submittingRef')
    }
  })

  test('sign-in/up distinguish offline and try-later, coded translations added', () => {
    expect(read('admin/src/pages/SignIn.tsx')).toContain('ERROR_OFFLINE')
    expect(read('frontend/src/pages/SignIn.tsx')).toContain('ERROR_MUST_CHANGE')
    expect(read('admin/src/pages/SignUp.tsx')).toContain('SIGN_UP_CHECK_EMAIL')
    const loc = read('backend/src/utils/errorLocalization.ts')
    for (const code of ['ELIGIBILITY_WARNING', 'MUST_CHANGE_PASSWORD', 'COUNTRY_IN_USE', 'AGENT_IN_USE', 'INVALID_SUPPLIER']) {
      expect(loc).toContain(`${code}:`)
    }
  })

  test('update user duplicate highlight', () => {
    const ui = read('admin/src/pages/UpdateUser.tsx')
    expect(ui).toContain('getDuplicateCreateError')
    expect(ui).toContain('errors.cinNumber')
    expect(ui).toContain('errors.passportNumber')
  })
})
