import fs from 'fs'
import path from 'path'
import * as adminForm from '../../admin/src/utils/formValidation'
import * as frontendForm from '../../frontend/src/utils/formValidation'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('E2E-A strict number parsing (whitespace/hex/exponent never become money)', () => {
  it('parseStrictNumber refuses empty, whitespace, hex, exponent, comma and Arabic-Indic digits', () => {
    for (const bad of ['', ' ', '   ', '0x10', '1e9', '12,5', '١٢٣', 'abc', '12a', '--5', 'Infinity', 'NaN', '+5', '.5', '5.']) {
      expect(adminForm.parseStrictNumber(bad)).toBeNull()
    }
    expect(adminForm.parseStrictNumber(null)).toBeNull()
    expect(adminForm.parseStrictNumber(undefined)).toBeNull()
    expect(adminForm.parseStrictNumber(Number.NaN)).toBeNull()
    expect(adminForm.parseStrictNumber(Number.POSITIVE_INFINITY)).toBeNull()
  })

  it('parseStrictNumber accepts plain decimals and trims surrounding space', () => {
    expect(adminForm.parseStrictNumber('0')).toBe(0)
    expect(adminForm.parseStrictNumber(' 250.50 ')).toBe(250.5)
    expect(adminForm.parseStrictNumber('-5')).toBe(-5)
    expect(adminForm.parseStrictNumber(42)).toBe(42)
  })

  it('admin and frontend copies agree on every helper', () => {
    const cases: [string, string][] = [['percent', '150'], ['percent', '10'], ['fixed', ' '], ['fixed', '500']]
    for (const [mode, value] of cases) {
      expect(frontendForm.isCommissionValueValid(mode, value)).toBe(adminForm.isCommissionValueValid(mode, value))
    }
    expect(frontendForm.isPlausiblePhone('0521454')).toBe(adminForm.isPlausiblePhone('0521454'))
    // R28 #7: Arabic-Indic phone digits accepted by both copies.
    expect(adminForm.isPlausiblePhone('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(frontendForm.isPlausiblePhone('٠٦١٢٣٤٥٦٧٨')).toBe(true)
    expect(adminForm.normalizePhone('٠٦١٢٣٤٥٦٧٨')).toBe('0612345678')
    expect(frontendForm.parseStrictNumber('0x10')).toBe(adminForm.parseStrictNumber('0x10'))
    expect(read('../admin/src/utils/formValidation.ts')).toBe(read('../frontend/src/utils/formValidation.ts'))
  })
})

describe('E2E-A money / commission / cash guards', () => {
  it('isMoneyValue rejects negative, zero (unless allowed), huge and whitespace', () => {
    expect(adminForm.isMoneyValue('-100')).toBe(false)
    expect(adminForm.isMoneyValue('0')).toBe(false)
    expect(adminForm.isMoneyValue('0', true)).toBe(true)
    expect(adminForm.isMoneyValue('10000001')).toBe(false)
    expect(adminForm.isMoneyValue('10000000')).toBe(true)
    expect(adminForm.isMoneyValue(' ')).toBe(false)
    expect(adminForm.isMoneyValue('600')).toBe(true)
  })

  it('commission percent is capped at 100 and whitespace is not 0', () => {
    expect(adminForm.isCommissionValueValid('percent', '150')).toBe(false)
    expect(adminForm.isCommissionValueValid('percent', '100')).toBe(true)
    expect(adminForm.isCommissionValueValid('percent', ' ')).toBe(false)
    expect(adminForm.isCommissionValueValid('percent', '-1')).toBe(false)
    expect(adminForm.isCommissionValueValid('fixed', '500')).toBe(true)
    expect(adminForm.isCommissionValueValid('perDay', '99999999')).toBe(false)
  })

  it('cash balance cannot be negative, empty or above the ceiling', () => {
    expect(adminForm.cashBalanceValid('-500')).toBe(false)
    expect(adminForm.cashBalanceValid('')).toBe(false)
    expect(adminForm.cashBalanceValid('0')).toBe(true)
    expect(adminForm.cashBalanceValid('99999999')).toBe(false)
  })

  it('return rates reject a negative or NaN rate instead of sending it to the API', () => {
    expect(adminForm.returnRatesValid(['', '2.5', '0'])).toBe(true)
    expect(adminForm.returnRatesValid(['-10'])).toBe(false)
    expect(adminForm.returnRatesValid(['abc'])).toBe(false)
    expect(adminForm.returnRatesValid(['99999999'])).toBe(false)
  })
})

describe('E2E-A quote / inspection / work-order / reminder guards', () => {
  it('an all-empty quote is invalid; subtotal or days x rate is required', () => {
    expect(adminForm.quoteNumbersValid({ days: '', dailyRate: '', subtotal: '', taxAmount: '' })).toBe(false)
    expect(adminForm.quoteNumbersValid({ days: '', dailyRate: '', subtotal: '900', taxAmount: '0' })).toBe(true)
    expect(adminForm.quoteNumbersValid({ days: '3', dailyRate: '300', subtotal: '', taxAmount: '' })).toBe(true)
    expect(adminForm.quoteNumbersValid({ days: '3', dailyRate: '', subtotal: '', taxAmount: '' })).toBe(false)
  })

  it('quote days must be whole and positive; money fields cannot be negative or huge', () => {
    expect(adminForm.quoteNumbersValid({ days: '-2', dailyRate: '300', subtotal: '', taxAmount: '' })).toBe(false)
    expect(adminForm.quoteNumbersValid({ days: '2.5', dailyRate: '300', subtotal: '', taxAmount: '' })).toBe(false)
    expect(adminForm.quoteNumbersValid({ days: '', dailyRate: '', subtotal: '-900', taxAmount: '' })).toBe(false)
    expect(adminForm.quoteNumbersValid({ days: '', dailyRate: '', subtotal: '900', taxAmount: '99999999' })).toBe(false)
  })

  it('inspection readings enforce odometer >= 0 and fuel 0-100', () => {
    expect(adminForm.inspectionReadingsValid('120000', '50')).toBe(true)
    expect(adminForm.inspectionReadingsValid('-1', '50')).toBe(false)
    expect(adminForm.inspectionReadingsValid('120000', '150')).toBe(false)
    expect(adminForm.inspectionReadingsValid('120000', '-5')).toBe(false)
    expect(adminForm.inspectionReadingsValid('', '50')).toBe(false)
    expect(adminForm.inspectionReadingsValid('120000', ' ')).toBe(false)
  })

  it('same-day work order range is valid; end before start is not', () => {
    expect(adminForm.dateRangeValid('2026-12-25', '2026-12-25')).toBe(true)
    expect(adminForm.dateRangeValid('2026-12-25', '2026-12-26')).toBe(true)
    expect(adminForm.dateRangeValid('2026-12-26', '2026-12-25')).toBe(false)
    expect(adminForm.dateRangeValid('', '2026-12-25')).toBe(false)
    expect(adminForm.dateRangeValid('not-a-date', '2026-12-25')).toBe(false)
  })

  it('reminder offsets are never silently dropped or deduplicated into a different schedule', () => {
    expect(adminForm.parseReminderOffsets('0, 24, 72')).toEqual([0, 24, 72])
    expect(adminForm.parseReminderOffsets('abc')).toBeNull()
    expect(adminForm.parseReminderOffsets('0, 9999')).toBeNull()
    expect(adminForm.parseReminderOffsets('24, 24')).toBeNull()
    expect(adminForm.parseReminderOffsets('')).toBeNull()
    expect(adminForm.parseReminderOffsets('0,')).toBeNull()
    expect(adminForm.parseReminderOffsets('-1')).toBeNull()
  })
})

describe('E2E-A phone / email / team / import / error-text guards', () => {
  it('plausible phone rejects the 7-digit stored number; Arabic-Indic digits accepted (R28 #7)', () => {
    expect(adminForm.isPlausiblePhone('0521454')).toBe(false)
    expect(adminForm.isPlausiblePhone('0618201196')).toBe(true)
    expect(adminForm.isPlausiblePhone('+212 618-201-196')).toBe(true)
    expect(adminForm.isPlausiblePhone('٠٦١٨٢٠١١٩٦')).toBe(true)
    expect(adminForm.isPlausiblePhone('')).toBe(false)
  })

  it('team member form requires non-blank name, real email and minimum password', () => {
    const ok = { fullName: 'Sara', email: 'sara@example.com', password: 'secret1', role: 'counterAgent' }
    expect(adminForm.teamMemberFormValid(ok, 6)).toBe(true)
    expect(adminForm.teamMemberFormValid({ ...ok, fullName: '   ' }, 6)).toBe(false)
    expect(adminForm.teamMemberFormValid({ ...ok, email: 'not-an-email' }, 6)).toBe(false)
    expect(adminForm.teamMemberFormValid({ ...ok, email: ' sara@example.com ' }, 6)).toBe(true)
    expect(adminForm.teamMemberFormValid({ ...ok, password: '123' }, 6)).toBe(false)
    expect(adminForm.teamMemberFormValid({ ...ok, role: '' }, 6)).toBe(false)
  })

  it('import file must be a non-empty .xlsx within 10 MB', () => {
    expect(adminForm.isImportFileValid('cars.xlsx', 2048)).toBe(true)
    expect(adminForm.isImportFileValid('cars.csv', 2048)).toBe(false)
    expect(adminForm.isImportFileValid('cars.xlsx', 0)).toBe(false)
    expect(adminForm.isImportFileValid('cars.xlsx', 11 * 1024 * 1024)).toBe(false)
  })

  it('API error text never shows raw HTML or a machine code', () => {
    expect(adminForm.sanitizeApiErrorText('<html><body>502 Bad Gateway</body></html>', 'Generic')).toBe('Generic')
    expect(adminForm.sanitizeApiErrorText('ELIGIBILITY_WARNING: Driver too young', 'Generic')).toBe('Driver too young')
    expect(adminForm.sanitizeApiErrorText('  Car already booked  ', 'Generic')).toBe('Car already booked')
    expect(adminForm.sanitizeApiErrorText('', 'Generic')).toBe('Generic')
    expect(adminForm.sanitizeApiErrorText('x'.repeat(500), 'Generic')).toHaveLength(401)
  })
})

describe('E2E-A wiring: dialogs use the guards (no silent Number() money)', () => {
  it('agents, quote, cash, return rates, recurring and billing validate before save', () => {
    expect(read('../admin/src/pages/Agents.tsx')).toContain('isCommissionValueValid')
    const invoices = read('../admin/src/pages/Invoices.tsx')
    expect(invoices).toContain('quoteNumbersValid')
    expect(invoices).toContain('isPlausiblePhone(qClientPhone)')
    const cash = read('../admin/src/pages/CashJournal.tsx')
    expect(cash).toContain('cashBalanceValid')
    expect(cash).toContain('transferFrom === transferTo')
    expect(read('../admin/src/components/ReturnSettingsForm.tsx')).toContain('returnRatesValid')
    expect(read('../admin/src/components/RecurringObligations.tsx')).toContain('isMoneyValue')
    expect(read('../admin/src/pages/Billing.tsx')).toContain('isMoneyValue')
    expect(read('../admin/src/pages/WhatsAppPayments.tsx')).toContain('isMoneyValue')
  })

  it('maintenance same-day work order, contract readings, delivery phone and booking commission', () => {
    const maintenance = read('../admin/src/pages/Maintenance.tsx')
    expect(maintenance).toContain('dateRangeValid(workOrderForm.scheduledStart, workOrderForm.scheduledEnd)')
    expect(maintenance).not.toContain('scheduledStart}T12:00:00`) >= new Date')
    expect(read('../admin/src/components/ContractOperations.tsx')).toContain('inspectionReadingsValid')
    expect(read('../admin/src/components/DeliveryFields.tsx')).toContain('isPlausiblePhone(leg.phone)')
    expect(read('../admin/src/pages/CreateBooking.tsx')).toContain('isCommissionValueValid')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('isCommissionValueValid')
  })

  it('reminders, team and imports validate instead of silently repairing input', () => {
    const reminders = read('../admin/src/pages/Reminders.tsx')
    expect(reminders).toContain('parseReminderOffsets')
    expect(reminders).not.toContain('.filter((n) => Number.isInteger(n)')
    expect(read('../admin/src/pages/Team.tsx')).toContain('teamMemberFormValid')
    expect(read('../admin/src/pages/Imports.tsx')).toContain('isImportFileValid')
  })

  it('error helpers sanitize HTML/code text in both apps', () => {
    expect(read('../admin/src/utils/helper.ts')).toContain('sanitizeApiErrorText')
    expect(read('../frontend/src/utils/helper.ts')).toContain('sanitizeApiErrorText')
    expect(read('../admin/src/components/RecordPaymentDialog.tsx')).toContain('getErrorMessage')
  })
})

describe('E2E-A wiring: zod models reject whitespace-only required fields', () => {
  it('admin models: contact, country, supplier, settings, signup, bank details', () => {
    expect(read('../admin/src/models/ContactForm.ts')).toContain('trim().length > 0')
    expect(read('../admin/src/models/CountryForm.ts')).toContain('trim().length > 0')
    expect(read('../admin/src/models/SupplierForm.ts')).toContain('fullName: z.string().refine')
    expect(read('../admin/src/models/SettingsForm.ts')).toContain('trim().length > 0')
    expect(read('../admin/src/models/SignUpForm.ts')).toContain('trim().length > 0')
    expect(read('../admin/src/models/BankDetailsForm.ts')).toContain('accountHolder: z.string().refine')
  })

  it('admin car/location/setting models: date price, seats/doors, coordinates, hour range', () => {
    const car = read('../admin/src/models/CarForm.ts')
    expect(car).not.toContain('!isNaN(Number(val))')
    expect(car).toContain("seats: z.string().refine")
    expect(car).toContain("doors: z.string().refine")
    const location = read('../admin/src/models/LocationForm.ts')
    expect(location).toContain('val.trim()')
    const setting = read('../admin/src/models/SettingForm.ts')
    expect(setting).toContain('minPickupDropoffHour')
    expect(setting).toContain('superRefine')
  })

  it('frontend models: contact, settings, signup whitespace and plausible phone', () => {
    expect(read('../frontend/src/models/ContactForm.ts')).toContain('trim().length > 0')
    expect(read('../frontend/src/models/SettingsForm.ts')).toContain('isPlausiblePhone')
    expect(read('../frontend/src/models/SettingsForm.ts')).not.toContain('isMobilePhone')
    expect(read('../frontend/src/models/SignUpForm.ts')).toContain('isPlausiblePhone')
    expect(read('../frontend/src/models/SignUpForm.ts')).not.toContain('isMobilePhone')
    expect(read('../frontend/src/models/CheckoutForm.ts')).toContain('isPlausiblePhone')
    expect(read('../frontend/src/models/CheckoutForm.ts')).not.toContain('isMobilePhone')
    expect(read('../frontend/src/pages/Checkout.tsx')).not.toContain('isMobilePhone')
  })
})
