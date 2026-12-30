import fs from 'fs'
import path from 'path'
import { isPlausiblePhone, isAcceptableWhatsAppNumber } from '../../admin/src/utils/clientWarnings'
import {
  isPlausiblePhone as backendPlausiblePhone,
  phoneChangeAllowed,
  isPhoneSaveAllowed,
} from '../src/utils/clientAttention'
import { normalizeWhatsAppNumber, whatsappChangeAllowed } from '../src/utils/whatsappNumber'
import * as helper from '../src/utils/helper'
import { invalidUserProfileField } from '../src/controllers/userController'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Opfix27 B - backend phone truth (opfix26 C residual)', () => {
  it('helper.isValidPhone is the plausible 9-15 digit rule, not any-locale mobile', () => {
    expect(helper.isValidPhone('0521454')).toBe(false)
    expect(helper.isValidPhone('12345')).toBe(false)
    expect(helper.isValidPhone('abcdefghij')).toBe(false)
    expect(helper.isValidPhone('0618201196')).toBe(true)
    expect(helper.isValidPhone('+212 618-201-196')).toBe(true)
    expect(helper.isValidPhone('0522 12 34 56')).toBe(true)
    // R28 #7: Arabic-Indic digits are the same phone digits.
    expect(helper.isValidPhone('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(backendPlausiblePhone('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(isPlausiblePhone('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(isAcceptableWhatsAppNumber('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(helper.isValidPhone('٠٦١٢٣')).toBe(false)
    expect(helper.isValidPhone(undefined)).toBe(false)
    expect(helper.isValidPhone(612345678 as never)).toBe(false)
  })

  it('create/signup profile validation rejects a new implausible phone, accepts real ones', () => {
    const ok = { email: 'a@b.co', fullName: 'Test Client', phone: '0618201196' }
    expect(invalidUserProfileField(ok)).toBeNull()
    expect(invalidUserProfileField({ ...ok, phone: '0521454' })).toBe('phone')
    expect(invalidUserProfileField({ ...ok, phone: '123' })).toBe('phone')
    expect(invalidUserProfileField({ ...ok, phone: '' })).toBeNull()
    expect(invalidUserProfileField({ ...ok, whatsappNumber: '123' })).toBe('whatsappNumber')
    expect(invalidUserProfileField({ ...ok, whatsappNumber: '0618201196' })).toBeNull()
  })

  it('unchanged existing invalid phone stays editable; changed-to-invalid is refused', () => {
    expect(phoneChangeAllowed('0521454', '0521454')).toBe(true)
    expect(phoneChangeAllowed(' 0521454 ', '0521454')).toBe(true)
    expect(phoneChangeAllowed('12345', '0521454')).toBe(false)
    expect(phoneChangeAllowed('0521454', undefined)).toBe(false)
    expect(phoneChangeAllowed('0618201196', '0521454')).toBe(true)
    expect(phoneChangeAllowed('', '0521454')).toBe(true)
    expect(phoneChangeAllowed(undefined, '0521454')).toBe(true)
  })

  it('model save rule: new/changed implausible refused, untouched legacy value allowed', () => {
    expect(isPhoneSaveAllowed('0521454', true, true)).toBe(false)
    expect(isPhoneSaveAllowed('0521454', false, true)).toBe(false)
    expect(isPhoneSaveAllowed('0521454', false, false)).toBe(true)
    expect(isPhoneSaveAllowed('0618201196', true, true)).toBe(true)
    expect(isPhoneSaveAllowed('', true, true)).toBe(true)
    expect(isPhoneSaveAllowed(undefined, true, true)).toBe(true)
  })

  it('user/supplier update, guest checkout, additional driver and imports enforce the rule', () => {
    const userCtrl = read('src/controllers/userController.ts')
    expect(userCtrl).toContain('phoneChangeAllowed')
    expect(userCtrl).toContain('whatsappChangeAllowed')
    expect(userCtrl).toContain('INVALID_PHONE_MESSAGE')
    const supplierCtrl = read('src/controllers/supplierController.ts')
    expect(supplierCtrl).toContain('phoneChangeAllowed')
    expect(supplierCtrl).toContain('whatsappChangeAllowed')
    expect(supplierCtrl).toContain('INVALID_PHONE_MESSAGE')
    expect(read('src/utils/clientAttention.ts')).toContain('Invalid phone: enter a valid phone number (9 to 15 digits')
    const bookingCtrl = read('src/controllers/bookingController.ts')
    expect(bookingCtrl).toContain('isPlausiblePhone(guestPhone)')
    expect(bookingCtrl).toContain('phoneChangeAllowed')
    const imports = read('src/utils/importWorkbook.ts')
    expect(imports).toContain('isPlausiblePhone')
    expect(imports).toContain("field: 'phone'")
    const userModel = read('src/models/User.ts')
    expect(userModel).toContain('isPhoneSaveAllowed')
    expect(userModel).not.toContain('isMobilePhone')
    const agentCtrl = read('src/controllers/agentController.ts')
    expect(agentCtrl).toContain('phoneChangeAllowed')
    expect(userCtrl).toContain('normalizedSupplierWhatsapp')
    const driverModel = read('src/models/AdditionalDriver.ts')
    expect(driverModel).toContain('isPhoneSaveAllowed')
    expect(driverModel).not.toContain('isMobilePhone')
  })
})

describe('Opfix27 B - WhatsApp number consistency', () => {
  it('admin acceptable-WhatsApp mirror agrees with backend normalisation', () => {
    const cases = [
      '0618201196', '+212 618-201-196', '00212618201196', '0522123456',
      '123', '061234567', '0521454', 'abcdefghij', '+2126182011961234', '',
    ]
    for (const value of cases) {
      const backend = value.trim() ? normalizeWhatsAppNumber(value).ok : false
      expect(isAcceptableWhatsAppNumber(value)).toBe(backend)
    }
    expect(isAcceptableWhatsAppNumber(undefined)).toBe(false)
  })

  it('unchanged existing invalid WhatsApp stays editable; changed-to-invalid refused', () => {
    expect(whatsappChangeAllowed('123', '123')).toBe(true)
    expect(whatsappChangeAllowed('456', '123')).toBe(false)
    expect(whatsappChangeAllowed('123', undefined)).toBe(false)
    expect(whatsappChangeAllowed('0618201196', '123')).toBe(true)
    expect(whatsappChangeAllowed('', '123')).toBe(true)
    expect(whatsappChangeAllowed(undefined, '123')).toBe(true)
  })

  it('client WhatsApp form uses the WhatsApp rule, not plain plausible-phone', () => {
    // 061234567 is 9 digits (plausible phone) but cannot become a
    // wa.me number; the form must refuse it like the API does.
    expect(isPlausiblePhone('061234567')).toBe(true)
    expect(isAcceptableWhatsAppNumber('061234567')).toBe(false)
    expect(backendPlausiblePhone('061234567')).toBe(true)
    const form = read('../admin/src/models/UserForm.ts')
    expect(form).toContain('isAcceptableWhatsAppNumber')
  })
})

describe('Opfix27 B - Supplier/Settings/agency phone forms', () => {
  it('no admin phone form uses any-locale isMobilePhone any more', () => {
    for (const rel of [
      '../admin/src/models/SupplierForm.ts',
      '../admin/src/models/SettingsForm.ts',
      '../admin/src/models/BookingForm.ts',
      '../admin/src/models/UserForm.ts',
    ]) {
      const src = read(rel)
      expect(src).not.toContain('isMobilePhone')
      expect(src).toContain('isPlausiblePhone')
      expect(src).toContain('makeSchema')
    }
    const supplierForm = read('../admin/src/models/SupplierForm.ts')
    expect(supplierForm).toContain('isAcceptableWhatsAppNumber')
  })

  it('update pages pass the saved numbers (allowance) and warn on existing invalid', () => {
    expect(read('../admin/src/pages/UpdateSupplier.tsx')).toContain('makeSchema(supplier?.phone')
    expect(read('../admin/src/pages/UpdateSupplier.tsx')).toContain('PHONE_EXISTING_INVALID')
    expect(read('../admin/src/pages/Settings.tsx')).toContain('makeSchema(user?.phone')
    expect(read('../admin/src/pages/Settings.tsx')).toContain('PHONE_EXISTING_INVALID')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('makeSchema(')
    expect(read('../admin/src/pages/UpdateUser.tsx')).toContain('isAcceptableWhatsAppNumber')
  })

  it('phone-not-valid message names the 9-15 digit rule in all four languages', () => {
    const lang = read('../admin/src/lang/common.ts')
    const lines = lang.split('\n').filter((l) => l.includes('PHONE_NOT_VALID:'))
    expect(lines).toHaveLength(4)
    for (const line of lines) {
      expect(line).toMatch(/9/)
      expect(line).toMatch(/15/)
    }
  })
})
