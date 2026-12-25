import fs from 'fs'
import path from 'path'
import { isPlausiblePhone, customerNeedsAttention } from '../../admin/src/utils/clientWarnings'
import { collapseAccessLogRows, accessLogLabelKey, humanizeAccessPath, humanizeAccessAction } from '../../admin/src/utils/accessLogLabels'
import { deliveryNeedsAttention, mergeDeliveryProblems } from '../../admin/src/utils/notificationDeliveries'
import { isPlausiblePhone as backendPlausiblePhone, clientAttentionMatch } from '../src/utils/clientAttention'
import { shouldLogAdminAccess, accessLogDedupeKey } from '../src/utils/accessLogDedupe'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Opfix26 C - customer phone/documents truth (operator gap 12)', () => {
  it('short/invalid phones are not plausible, real MA/intl numbers are', () => {
    expect(isPlausiblePhone('0521454')).toBe(false)
    expect(isPlausiblePhone('12345')).toBe(false)
    expect(isPlausiblePhone('abcdefghij')).toBe(false)
    expect(isPlausiblePhone('')).toBe(false)
    expect(isPlausiblePhone(undefined)).toBe(false)
    expect(isPlausiblePhone('0618201196')).toBe(true)
    expect(isPlausiblePhone('+212 618-201-196')).toBe(true)
    expect(isPlausiblePhone('0522 12 34 56')).toBe(true)
    // Backend mirror agrees (dashboard count + list flag use it).
    expect(backendPlausiblePhone('0521454')).toBe(false)
    expect(backendPlausiblePhone('0618201196')).toBe(true)
  })

  it('attention = missing/expired documents or invalid phone, never clean rows', () => {
    expect(customerNeedsAttention({ documentsMissing: true, phone: '0618201196' })).toBe(true)
    expect(customerNeedsAttention({ documentsExpired: true, phone: '0618201196' })).toBe(true)
    expect(customerNeedsAttention({ clientDocumentsCount: 0, phone: '0618201196' })).toBe(true)
    expect(customerNeedsAttention({ clientDocumentsCount: 2, phone: '0521454' })).toBe(true)
    expect(customerNeedsAttention({ clientDocumentsCount: 2, phone: '0618201196' })).toBe(false)
    expect(customerNeedsAttention({ clientDocumentsCount: 2 })).toBe(false)
  })

  it('backend attention match covers missing docs, expired identity and short phone', () => {
    const match = JSON.stringify(clientAttentionMatch(new Date('2026-12-25T00:00:00Z')))
    expect(match).toContain('clientDocuments')
    expect(match).toContain('cinExpiry')
    expect(match).toContain('phone')
  })

  it('dashboard queue, clients filter, list warnings and form validation are wired', () => {
    const dash = read('../admin/src/pages/Dashboard.tsx')
    expect(dash).toContain('CUSTOMERS_ATTENTION')
    expect(dash).toContain('attention: true')
    expect(dash).toContain('/clients?attention=1')
    const clients = read('../admin/src/pages/Clients.tsx')
    expect(clients).toContain('FILTER_ATTENTION')
    expect(clients).toContain('attention')
    const list = read('../admin/src/components/UserList.tsx')
    expect(list).toContain('PHONE_INVALID_WARNING')
    expect(list).toContain('DOCUMENTS_MISSING')
    const form = read('../admin/src/models/UserForm.ts')
    expect(form).toContain('isPlausiblePhone')
    // Existing invalid data stays editable: unchanged value is allowed.
    expect(form).toContain('makeSchema')
    expect(read('../admin/src/pages/UpdateUser.tsx')).toContain('makeSchema(user?.phone')
    const ctrl = read('src/controllers/userController.ts')
    expect(ctrl).toContain('filters?.attention')
    expect(ctrl).toContain('phoneInvalid')
  })
})

describe('Opfix26 C - notification deliveries + agency label (opfix25 B residual)', () => {
  it('only failed/queued/sending deliveries need attention; sent never does', () => {
    expect(deliveryNeedsAttention('failed')).toBe(true)
    expect(deliveryNeedsAttention('queued')).toBe(true)
    expect(deliveryNeedsAttention('sending')).toBe(true)
    expect(deliveryNeedsAttention('sent')).toBe(false)
    const merged = mergeDeliveryProblems([
      [{ _id: 'a', status: 'failed', createdAt: '2026-12-25T10:00:00Z' }],
      [{ _id: 'b', status: 'queued', createdAt: '2026-12-25T11:00:00Z' }, { _id: 'a', status: 'failed', createdAt: '2026-12-25T10:00:00Z' }],
    ] as never)
    expect(merged.map((r) => r._id)).toEqual(['b', 'a'])
  })

  it('admin Notifications shows delivery problems with status + agency, inbox rows carry agency', () => {
    const list = read('../admin/src/components/NotificationList.tsx')
    expect(list).toContain('DELIVERY_PROBLEMS')
    expect(list).toContain('NotificationDeliveryService')
    expect(list).toContain('agencyName')
    const ctrl = read('src/controllers/notificationController.ts')
    expect(ctrl).toContain('agencyName')
    const deliveryCtrl = read('src/controllers/notificationDeliveryController.ts')
    expect(deliveryCtrl).toContain("populate('supplier'")
    expect(deliveryCtrl).toContain("populate('recipient'")
  })
})

describe('Opfix26 C - admin access log noise/labels (operator gap 15)', () => {
  it('consecutive identical polling rows collapse with a repeat count', () => {
    const row = (id: string, at: string, p = '/api/rental-payments/whatsapp-queue') => ({
      _id: id, actor: { _id: 'admin1' }, agency: null, action: 'agency:readPayments', method: 'GET', path: p, createdAt: at,
    })
    const collapsed = collapseAccessLogRows([
      row('1', '2026-12-25T10:00:10Z'),
      row('2', '2026-12-25T10:00:05Z'),
      row('3', '2026-12-25T10:00:01Z', '/api/rental-payments/pending-refunds'),
      row('4', '2026-12-25T09:59:00Z'),
    ] as never)
    expect(collapsed).toHaveLength(3)
    expect(collapsed[0].repeats).toBe(2)
    expect(collapsed[0].firstAt).toBe('2026-12-25T10:00:05Z')
    expect(collapsed[2].repeats).toBe(1)
  })

  it('known polling paths get human labels, raw paths humanize, actions humanize', () => {
    expect(accessLogLabelKey('/api/rental-payments/whatsapp-queue')).toBe('LABEL_WHATSAPP_QUEUE')
    expect(accessLogLabelKey('/api/rental-payments/pending-refunds')).toBe('LABEL_PENDING_REFUNDS')
    expect(accessLogLabelKey('/api/something-else')).toBeNull()
    expect(humanizeAccessPath('/api/rental-payments/whatsapp-queue')).toBe('rental payments / whatsapp queue')
    expect(humanizeAccessPath('/api/bookings/507f1f77bcf86cd799439011')).toBe('bookings / :id')
    expect(humanizeAccessAction('agency:readPayments')).toBe('Read payments')
  })

  it('write-side dedupe skips identical GET polling inside the window, never writes', () => {
    const now = 1_000_000
    expect(shouldLogAdminAccess('GET', now - 5_000, now)).toBe(false)
    expect(shouldLogAdminAccess('GET', now - 61_000, now)).toBe(true)
    expect(shouldLogAdminAccess('GET', undefined, now)).toBe(true)
    expect(shouldLogAdminAccess('POST', now - 5_000, now)).toBe(true)
    expect(accessLogDedupeKey('a', null, 'agency:readPayments', 'GET', '/api/x'))
      .not.toBe(accessLogDedupeKey('a', 'agency1', 'agency:readPayments', 'GET', '/api/x'))
  })

  it('page uses collapsed rows + human labels and no Platform-wide mislabel', () => {
    const page = read('../admin/src/pages/AdminAccessLog.tsx')
    expect(page).toContain('collapseAccessLogRows')
    expect(page).toContain('accessLogLabelKey')
    const lang = read('../admin/src/lang/admin-access-log.ts')
    expect(lang).not.toContain("'Platform-wide'")
    expect(lang).toContain('All agencies')
    const auth = read('src/utils/agencyAuthorization.ts')
    expect(auth).toContain('shouldLogAdminAccess')
  })
})
