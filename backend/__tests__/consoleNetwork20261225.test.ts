import fs from 'fs'
import path from 'path'
import * as adminRetry from '../../admin/src/utils/networkRetry'
import * as frontendRetry from '../../frontend/src/utils/networkRetry'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// Console-network 25 Dec 2026: screenshot showed ERR_CONNECTION_CLOSED
// + AxiosError "Network Error" on whatsapp-queue?page=1&size=1,
// pending-refunds, all-suppliers and Cars at once, plus an uncaught
// promise from NotificationContext, while prod health was ok on
// f99813ae and the 7089f9ce deploy was in flight. Simultaneous
// transport failure on unrelated endpoints = API restart/cutover,
// not an endpoint bug. The fix is resilience: silent bounded retry
// for reads, no uncaught background fetches, badge keep-last/backoff.

const networkError = (method = 'get') => ({
  code: 'ERR_NETWORK',
  message: 'Network Error',
  config: { method },
})

describe('console-network: silent retry decision (admin + frontend copies)', () => {
  it('retries a GET network error with backoff, then stops', () => {
    expect(adminRetry.networkRetryDelayMs(networkError(), 0)).toBe(2000)
    expect(adminRetry.networkRetryDelayMs(networkError(), 1)).toBe(5000)
    expect(adminRetry.networkRetryDelayMs(networkError(), 2)).toBeNull()
    expect(adminRetry.networkRetryDelayMs(networkError(), 5)).toBeNull()
  })

  it('retries HEAD and a bare "Network Error" message', () => {
    expect(adminRetry.networkRetryDelayMs(networkError('head'), 0)).toBe(2000)
    expect(adminRetry.networkRetryDelayMs({ message: 'Network Error', config: { method: 'get' } }, 0)).toBe(2000)
    expect(adminRetry.networkRetryDelayMs({ code: 'ERR_NETWORK' }, 0)).toBe(2000)
  })

  it('never retries mutations (a lost write response may have applied)', () => {
    for (const method of ['post', 'put', 'patch', 'delete']) {
      expect(adminRetry.networkRetryDelayMs(networkError(method), 0)).toBeNull()
    }
  })

  it('never retries an HTTP answer, a timeout, or junk', () => {
    expect(adminRetry.networkRetryDelayMs({ ...networkError(), response: { status: 502 } }, 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded', config: { method: 'get' } }, 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs({ code: 'OFFLINE_NO_NETWORK', config: { method: 'post' } }, 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs(null, 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs(undefined, 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs('Network Error', 0)).toBeNull()
    expect(adminRetry.networkRetryDelayMs(networkError(), -1)).toBeNull()
  })

  it('admin and frontend copies agree and stay byte-identical', () => {
    expect(frontendRetry.NETWORK_RETRY_DELAYS_MS).toEqual(adminRetry.NETWORK_RETRY_DELAYS_MS)
    expect(frontendRetry.networkRetryDelayMs(networkError(), 0)).toBe(adminRetry.networkRetryDelayMs(networkError(), 0))
    expect(read('../admin/src/utils/networkRetry.ts')).toBe(read('../frontend/src/utils/networkRetry.ts'))
  })
})

describe('console-network: wiring (no uncaught background fetch)', () => {
  it('both axios instances install the bounded GET retry interceptor', () => {
    for (const app of ['admin', 'frontend']) {
      const src = read(`../${app}/src/services/axiosInstance.ts`)
      expect(src).toContain('networkRetryDelayMs')
      expect(src).toContain('interceptors.response.use')
      expect(src).toContain('__gaNetworkRetryCount')
    }
  })

  it('NotificationContext catches, keeps last count and retries bounded (both apps, identical)', () => {
    for (const app of ['admin', 'frontend']) {
      const src = read(`../${app}/src/context/NotificationContext.tsx`)
      expect(src).toContain('catch {')
      expect(src).toContain('attempt < 2')
      expect(src).toContain('void checkNotifications()')
      // The old uncaught shape: bare await with no catch in the provider.
      expect(src).not.toContain('const notificationCounter = await NotificationService.getNotificationCounter(currentUser._id!)\n      setNotificationCount(notificationCounter.count)\n    }')
    }
    expect(read('../admin/src/context/NotificationContext.tsx'))
      .toBe(read('../frontend/src/context/NotificationContext.tsx'))
  })

  it('Header money badge keeps last known value and backs off; bank-details init cannot wedge', () => {
    const header = read('../admin/src/components/Header.tsx')
    expect(header).toContain('moneyBadgePartsRef')
    expect(header).toContain('Math.min(240000, 60000 * 2 ** failures)')
    expect(header).not.toContain('globalThis.setInterval(load, 60000)')
    expect(header).not.toContain('catch { if (!cancelled) setMoneyBadge(0) }')
    expect(header).toContain('void init()')
  })

  it('already-caught surfaces stay caught (Cars all-suppliers, Dashboard queue)', () => {
    const cars = read('../admin/src/pages/Cars.tsx')
    expect(cars).toContain('await SupplierService.getAllSuppliers()')
    expect(cars).toContain('catch (err)')
    const dashboard = read('../admin/src/pages/Dashboard.tsx')
    expect(dashboard).toContain('Promise.allSettled')
    expect(dashboard).toContain('RentalPaymentService.pendingRefunds()')
  })
})
