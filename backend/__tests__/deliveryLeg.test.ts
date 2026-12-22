import { describe, expect, test } from '@jest/globals'
import { deliveryLegsEqual, flatFeesTotal, parseDeliveryLeg, storedDeliveryLeg } from '../src/utils/bookingDelivery'

// Delivery-to-customer / collection-from-customer (22 Dec 2026).
describe('parseDeliveryLeg', () => {
  test('absent leg = not requested, no fee', () => {
    expect(parseDeliveryLeg('delivery', undefined)).toEqual({ ok: true, leg: { requested: false, fee: 0 } })
    expect(parseDeliveryLeg('collection', null)).toEqual({ ok: true, leg: { requested: false, fee: 0 } })
  })

  test('not requested clears address/phone and never charges a fee', () => {
    const result = parseDeliveryLeg('delivery', { requested: false, address: 'Hotel X', phone: '0612345678', fee: 99 })
    expect(result).toEqual({ ok: true, leg: { requested: false, fee: 0 } })
  })

  test('requested with address + explicit fee (0 = free, beats agency default)', () => {
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel Marina, Tangier', fee: 50 }, 40))
      .toEqual({ ok: true, leg: { requested: true, address: 'Hotel Marina, Tangier', phone: undefined, fee: 50 } })
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel Marina, Tangier', fee: 0 }, 40))
      .toEqual({ ok: true, leg: { requested: true, address: 'Hotel Marina, Tangier', phone: undefined, fee: 0 } })
  })

  test('untouched fee falls back to the agency default, else 0', () => {
    expect(parseDeliveryLeg('collection', { requested: true, address: 'Airport TNG' }, 30))
      .toEqual({ ok: true, leg: { requested: true, address: 'Airport TNG', phone: undefined, fee: 30 } })
    expect(parseDeliveryLeg('collection', { requested: true, address: 'Airport TNG' }))
      .toEqual({ ok: true, leg: { requested: true, address: 'Airport TNG', phone: undefined, fee: 0 } })
  })

  test('validation: address required, fee numeric >= 0, requested boolean, phone shape', () => {
    expect(parseDeliveryLeg('delivery', { requested: true, fee: 10 }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'ab' }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel X', fee: -5 }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel X', fee: '50' }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: 'yes', address: 'Hotel X' }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel X', phone: 'call me' }).ok).toBe(false)
    expect(parseDeliveryLeg('delivery', { requested: true, address: 'Hotel X', phone: '+212 612-345678' }).ok).toBe(true)
  })

  test('unknown keys are dropped (allowlist)', () => {
    const result = parseDeliveryLeg('delivery', { requested: true, address: 'Hotel X', fee: 10, isAdmin: true })
    expect(result.ok && result.leg).toEqual({ requested: true, address: 'Hotel X', phone: undefined, fee: 10 })
  })
})

describe('storedDeliveryLeg / flatFeesTotal', () => {
  test('legacy absent leg reads as not requested', () => {
    expect(storedDeliveryLeg(undefined)).toEqual({ requested: false, fee: 0 })
    expect(storedDeliveryLeg({ requested: false, fee: 99 })).toEqual({ requested: false, fee: 0 })
  })

  test('flat fees = one-way + delivery + collection', () => {
    expect(flatFeesTotal({
      oneWayFee: 20,
      delivery: { requested: true, address: 'Hotel X', fee: 50 },
      returnCollection: { requested: true, address: 'Airport', fee: 30 },
    })).toBe(100)
    expect(flatFeesTotal({})).toBe(0)
  })

  test('leg equality ignores fee float noise', () => {
    expect(deliveryLegsEqual(
      { requested: true, address: 'Hotel X', fee: 50 },
      { requested: true, address: 'Hotel X', fee: 50.001 },
    )).toBe(true)
    expect(deliveryLegsEqual(
      { requested: true, address: 'Hotel X', fee: 50 },
      { requested: false, fee: 0 },
    )).toBe(false)
  })
})
