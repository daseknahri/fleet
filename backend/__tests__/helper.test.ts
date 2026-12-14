import * as helper from '../src/utils/helper'

describe('Test string to boolean', () => {
  it('should convert a string to boolean', () => {
    // test success (true)
    expect(helper.StringToBoolean('true')).toBeTruthy()
    // test success (false)
    expect(helper.StringToBoolean('false')).toBeFalsy()
    // test success (falsy value)
    expect(helper.StringToBoolean('')).toBeFalsy()
  })
})

describe('Test join url', () => {
  it('should join two url parts', () => {
    // test success (second part starts with slash)
    expect(helper.joinURL('part1/', '/part2')).toBe('part1/part2')
    // test success (first part not ending with slash)
    expect(helper.joinURL('part1', '/part2')).toBe('part1/part2')
    // test success (second part not starting with slash)
    expect(helper.joinURL('part1/', 'part2')).toBe('part1/part2')
    expect(helper.joinURL('part1', '')).toBe('')
    expect(helper.joinURL('', 'part2')).toBe('part2')
  })
})

describe('Test clone', () => {
  it('should clone an object or an array', () => {
    // test success (object)
    expect(helper.clone({ foo: 'bar' })).toStrictEqual({ foo: 'bar' })
    // test success (array)
    expect(helper.clone([1, 2, 3])).toStrictEqual([1, 2, 3])
  })
})

describe('Test trim', () => {
  it('should test trim', () => {
    // test success (begins and ends with spaces)
    expect(helper.trim('   xxxxxxxx   ', ' ')).toBe('xxxxxxxx')
  })
})

describe('Test getStripeLocale', () => {
  it('should test getStripeLocale', () => {
    // test success (value found)
    expect(helper.getStripeLocale('en')).toBe('en')
    // test success (value not found so should return default one)
    expect(helper.getStripeLocale('')).toBe('auto')
  })
})

describe('Test safeStringify', () => {
  it('should safe stringify an object', () => {
    // test success (object)
    expect(helper.safeStringify({ foo: 'bar' })).toStrictEqual('{"foo":"bar"}')
    // test failure
    const obj = {
      get foo() {
        throw new Error('Cannot access foo')
      }
    }
    expect(helper.safeStringify(obj)).toStrictEqual('[Unserializable object]')
  })
})

describe('Test days', () => {
  it('should return number of days between two dates', () => {
    expect(helper.days(new Date(2025, 0, 1), new Date(2025, 0, 3))).toBe(2)
    expect(helper.days(undefined, undefined)).toBe(0)
  })
})

describe('formatPayPalPrice', () => {
  it('should format PayPal price', () => {
    expect(helper.formatPayPalPrice(11)).toBe('11.00')
    expect(helper.formatPayPalPrice(11.1)).toBe('11.10')
    expect(helper.formatPayPalPrice(11.12)).toBe('11.12')
  })
})

describe('delay', () => {
  it('should delay in ms', async () => {
    let res = true
    try {
      await helper.delay(100)
    } catch {
      res = false
    }
    expect(res).toBeTruthy()
  })
})

describe('Test safeStringify redaction (R13-ROB-04)', () => {
  it('should redact sensitive keys, nested 3 deep, case-insensitively', () => {
    const out = helper.safeStringify({
      name: 'John',
      email: 'john@example.com',
      Password: 'hunter2',
      nested: {
        level2: {
          iban: 'FR7630001007941234567890185',
          swiftBic: 'BNPAFRPP',
          token: 'tok_123',
          phone: '+212600000000',
          address: '1 rue Test',
          cardNumber: '4242424242424242',
          cvv: '123',
          accountNumber: '00123456789',
          secret: 's3cr3t',
        },
      },
      tags: [{ email: 'a@b.c' }, { note: 'keep me' }],
    })
    const parsed = JSON.parse(out)
    expect(parsed.name).toBe('John')
    expect(parsed.email).toBe('[REDACTED]')
    expect(parsed.Password).toBe('[REDACTED]')
    expect(parsed.nested.level2.iban).toBe('[REDACTED]')
    expect(parsed.nested.level2.swiftBic).toBe('[REDACTED]')
    expect(parsed.nested.level2.token).toBe('[REDACTED]')
    expect(parsed.nested.level2.phone).toBe('[REDACTED]')
    expect(parsed.nested.level2.address).toBe('[REDACTED]')
    expect(parsed.nested.level2.cardNumber).toBe('[REDACTED]')
    expect(parsed.nested.level2.cvv).toBe('[REDACTED]')
    expect(parsed.nested.level2.accountNumber).toBe('[REDACTED]')
    expect(parsed.nested.level2.secret).toBe('[REDACTED]')
    expect(parsed.tags[0].email).toBe('[REDACTED]')
    expect(parsed.tags[1].note).toBe('keep me')
  })

  it('should pass non-sensitive keys through untouched', () => {
    expect(helper.safeStringify({ foo: 'bar', count: 3 })).toStrictEqual('{"foo":"bar","count":3}')
  })

  it('should not throw on circular input', () => {
    const obj: Record<string, unknown> = { name: 'loop' }
    obj.self = obj
    let out = ''
    expect(() => {
      out = helper.safeStringify(obj)
    }).not.toThrow()
    expect(typeof out).toBe('string')
    expect(out).toContain('[DEPTH LIMIT]')
  })

  it('should truncate a 20,000-char body', () => {
    const out = helper.safeStringify({ note: 'x'.repeat(20000) })
    expect(out.length).toBeLessThanOrEqual(10000 + '…[TRUNCATED]'.length)
    expect(out.endsWith('…[TRUNCATED]')).toBe(true)
  })

  it('should expose redactForLog for structured use', () => {
    const redacted = helper.redactForLog({ iban: 'FR00', keep: 1 }) as Record<string, unknown>
    expect(redacted.iban).toBe('[REDACTED]')
    expect(redacted.keep).toBe(1)
  })
})
