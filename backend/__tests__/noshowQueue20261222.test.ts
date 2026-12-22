import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import { noShowQueuePhase, noShowQueueRoleAllowed } from '../src/controllers/bookingController'

// No-show call queue stuck on "Please wait..." (22 Dec 2026).
// Root cause was frontend: `queue === null` meant both "loading" and
// "fetch failed", so any 403/timeout/offline error hung forever.
// These tests pin (a) the backend phase/role rules the endpoint
// serves, and (b) the admin source contract that loading always
// resolves to rows / empty / visible error with retry.

const pickup = new Date('2026-12-22T10:00:00.000Z')
const at = (iso: string) => new Date(iso).getTime()

describe('noShowQueuePhase', () => {
  test('pickup passed, no call yet: call-now, cancelAfter = pickup + 2h', () => {
    const { cancelAfter, phase } = noShowQueuePhase(pickup, undefined, at('2026-12-22T10:30:00.000Z'))
    expect(phase).toBe('call-now')
    expect(cancelAfter.toISOString()).toBe('2026-12-22T12:00:00.000Z')
  })

  test('no-answer inside the 2h wait: waiting', () => {
    const { phase } = noShowQueuePhase(
      pickup,
      { callOutcome: 'noAnswer', calledAt: new Date('2026-12-22T10:05:00.000Z') },
      at('2026-12-22T11:00:00.000Z'),
    )
    expect(phase).toBe('waiting')
  })

  test('2h wait passed (with or without a call): cancel-now', () => {
    expect(noShowQueuePhase(pickup, undefined, at('2026-12-22T12:00:00.000Z')).phase).toBe('cancel-now')
    expect(noShowQueuePhase(
      pickup,
      { callOutcome: 'noAnswer', calledAt: new Date('2026-12-22T10:05:00.000Z') },
      at('2026-12-22T13:00:00.000Z'),
    ).phase).toBe('cancel-now')
  })

  test('coming recorded at/after pickup inside the window: coming', () => {
    const { phase } = noShowQueuePhase(
      pickup,
      { callOutcome: 'coming', calledAt: new Date('2026-12-22T10:10:00.000Z') },
      at('2026-12-22T11:00:00.000Z'),
    )
    expect(phase).toBe('coming')
  })

  test('coming but still absent at pickup+2h: cancel-now, not coming forever', () => {
    const { phase } = noShowQueuePhase(
      pickup,
      { callOutcome: 'coming', calledAt: new Date('2026-12-22T10:10:00.000Z') },
      at('2026-12-22T12:30:00.000Z'),
    )
    expect(phase).toBe('cancel-now')
  })

  test('coming recorded before pickup does not hold the queue row', () => {
    const { phase } = noShowQueuePhase(
      pickup,
      { callOutcome: 'coming', calledAt: new Date('2026-12-22T09:00:00.000Z') },
      at('2026-12-22T10:30:00.000Z'),
    )
    expect(phase).toBe('call-now')
  })
})

describe('noShowQueueRoleAllowed (driver phones: reservation staff only)', () => {
  test('owner/manager/counter/accountant allowed', () => {
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.Owner)).toBe(true)
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.Manager)).toBe(true)
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.CounterAgent)).toBe(true)
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.Accountant)).toBe(true)
  })

  test('mechanic/read-only refused (endpoint 403, UI does not offer the button)', () => {
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.Mechanic)).toBe(false)
    expect(noShowQueueRoleAllowed(bookcarsTypes.AgencyRole.ReadOnly)).toBe(false)
  })

  test('no agency role (platform admin path) is decided by the other endpoint checks', () => {
    expect(noShowQueueRoleAllowed(undefined)).toBe(true)
  })
})

// Admin source contract: works from backend/__tests__ (ts-jest style)
// and from backend/dist/__tests__ (compiled run).
const readAdmin = (rel: string): string => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, '..', '..', 'admin', rel),
    path.resolve(here, '..', '..', '..', 'admin', rel),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) {
    throw new Error(`admin source not found: ${rel} (tried ${candidates.join(', ')})`)
  }
  return fs.readFileSync(found, 'utf-8').replace(/\r\n/g, '\n')
}

describe('admin no-show queue loading contract (never stuck on Please wait)', () => {
  const component = readAdmin('src/components/BookingSituationActions.tsx')
  const service = readAdmin('src/services/BookingService.ts')
  const lang = readAdmin('src/lang/booking-situations.ts')

  test('loading is an explicit status, not the null-queue sentinel', () => {
    expect(component).toContain("useState<'idle' | 'loading' | 'loaded' | 'error'>")
    expect(component).not.toContain('setQueue(null)')
    expect(component).not.toContain('{queue === null')
  })

  test('fetch failure resolves to a visible error with retry', () => {
    expect(component).toContain("setQueueStatus('error')")
    expect(component).toContain('NOSHOW_QUEUE_RETRY')
    expect(component).toContain('queueError || strings.NOSHOW_QUEUE_ERROR')
  })

  test('empty and loaded states are distinct from loading', () => {
    expect(component).toContain("queueStatus === 'loaded' && queue.length === 0")
    expect(component).toContain('NOSHOW_QUEUE_EMPTY')
    expect(component).toContain("queueStatus === 'loading'")
  })

  test('queue refreshes after a recorded no-show call and on demand', () => {
    expect(component).toContain('NOSHOW_QUEUE_REFRESH')
    const confirmAt = component.indexOf('BookingService.noShowCall')
    const refreshAt = component.indexOf('void loadQueue()', confirmAt)
    expect(confirmAt).toBeGreaterThan(-1)
    expect(refreshAt).toBeGreaterThan(confirmAt)
  })

  test('mechanic/read-only are not offered a button that only 403s', () => {
    expect(component).toContain('canViewQueue')
    expect(component).toContain('NOSHOW_QUEUE_STAFF_ONLY')
  })

  test('service caps the wait, takes an abort signal and validates the shape', () => {
    expect(service).toContain('timeout: 15000')
    expect(service).toContain('signal')
    expect(service).toContain('Array.isArray(res.data)')
    expect(service).toContain('NOSHOW_QUEUE_BAD_RESPONSE')
  })

  test('new strings exist in all four locales (fr/en/ar/es)', () => {
    for (const key of ['NOSHOW_QUEUE_ERROR', 'NOSHOW_QUEUE_RETRY', 'NOSHOW_QUEUE_REFRESH', 'NOSHOW_QUEUE_STAFF_ONLY']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
  })
})
