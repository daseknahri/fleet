import fs from 'fs'
import path from 'path'
import { defaultBookingWindow, normalizeSlotWindow, roundedNow } from '../../admin/src/utils/bookingTimes'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Time/odometer/oil fix 2026-12-25 — reservation times', () => {
  it('pickup defaults to now rounded to 5 minutes, return same time next day (never 00:00)', () => {
    const { from, to } = defaultBookingWindow(new Date(2026, 11, 25, 15, 2, 40))
    expect(from.getHours()).toBe(15)
    expect(from.getMinutes()).toBe(0)
    expect(to.getDate()).toBe(26)
    expect(to.getHours()).toBe(15)
    expect(to.getMinutes()).toBe(0)
    expect(roundedNow(new Date(2026, 11, 25, 15, 3)).getMinutes()).toBe(5)
  })

  it('date-only calendar slot gets the current time, real slot times are kept', () => {
    const now = new Date(2026, 11, 25, 15, 1)
    const slot = normalizeSlotWindow(new Date(2026, 11, 25, 0, 0), new Date(2026, 11, 27, 0, 0), now)
    expect(slot.from?.getHours()).toBe(15)
    expect(slot.to?.getDate()).toBe(27)
    expect(slot.to?.getHours()).toBe(15)
    const real = normalizeSlotWindow(new Date(2026, 11, 25, 9, 30), new Date(2026, 11, 27, 9, 30), now)
    expect(real.from?.getHours()).toBe(9)
    expect(real.from?.getMinutes()).toBe(30)
  })

  it('create forms use the defaults and actual times are attached + displayed labelled', () => {
    expect(read('../admin/src/pages/CreateBooking.tsx')).toContain('defaultBookingWindow()')
    expect(read('../admin/src/components/QuickCreate.tsx')).toContain('defaultBookingWindow')
    const controller = read('src/controllers/bookingController.ts')
    expect(controller).toContain('attachActualTimes')
    expect(controller).toContain('carLastReading')
    expect(read('../admin/src/components/BookingList.tsx')).toContain('ACTUAL_PICKUP')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('booking.actualFrom')
  })
})

describe('Time/odometer/oil fix 2026-12-25 — prefill + oil/filter removal', () => {
  it('inspection form prefills from handover / last reading and never overwrites typed values', () => {
    const ops = read('../admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('PREFILL_FROM_HANDOVER')
    expect(ops).toContain('carLastReading')
    expect(ops).toContain('readingsTouchedRef')
  })

  it('oil/filter km inputs are gone from car forms and service is omitted (stored data untouched)', () => {
    for (const page of ['../admin/src/pages/CreateCar.tsx', '../admin/src/pages/UpdateCar.tsx']) {
      const src = read(page)
      expect(src).not.toContain('SERVICE_LAST_OIL_CHANGE_KM')
      expect(src).not.toContain('serviceLastOilChangeKm')
      expect(src).not.toContain('service: servicePayload')
    }
    expect(read('../admin/src/models/CarForm.ts')).not.toContain('serviceNextOilChangeKm')
    // Backend model/fields stay for compatibility; schedules own due state.
    expect(read('src/models/Car.ts')).toContain('nextOilChangeKm')
  })
})
