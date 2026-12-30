import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from '@jest/globals'
import { distinctReceivedCount, isQrExpired, mergePhoneMedia, qrLegSwitchNeedsWarning } from '../../admin/src/utils/qrPhoneMedia'
import { completionFeedbackForService, completionFeedbackForWorkOrder } from '../../admin/src/utils/maintenanceCompletion'
import { classifyInspectError } from '../../frontend/src/utils/inspectUploadError'

// Eye batch 24 Dec 2026: QR poll merge, leg switch, expiry, phone
// offline-vs-invalid, maintenance completion feedback, fail-closed
// cash/reverse gates.
describe('QR phone poll merge preserves operator actions', () => {
  const media = [
    { type: 'handover', kind: 'photo', slot: 'front', file: 'phone-front-1.jpg' },
    { type: 'handover', kind: 'photo', slot: 'front', file: 'phone-front-2.jpg' },
    { type: 'handover', kind: 'photo', slot: 'rear', file: 'phone-rear.jpg' },
    { type: 'handover', kind: 'video', file: 'phone-video.mp4' },
    { type: 'handover', kind: 'video', file: 'removed-video.mp4' },
  ]

  it('manual slot wins over phone retakes, other slots take latest phone shot', () => {
    const merged = mergePhoneMedia({
      slotPhotos: { front: 'manual-front.jpg' },
      manualSlots: new Set(['front']),
      videoFiles: [],
      removedVideoFiles: new Set(),
      media,
    })
    expect(merged.slotPhotos.front).toBe('manual-front.jpg')
    expect(merged.slotPhotos.rear).toBe('phone-rear.jpg')
  })

  it('removed video is never re-added, new phone video appears', () => {
    const merged = mergePhoneMedia({
      slotPhotos: {},
      manualSlots: new Set(),
      videoFiles: ['manual-video.mp4'],
      removedVideoFiles: new Set(['removed-video.mp4']),
      media,
    })
    expect(merged.videoFiles).toEqual(['manual-video.mp4', 'phone-video.mp4'])
  })

  it('received count is distinct slots + videos, retakes do not inflate', () => {
    expect(distinctReceivedCount(media)).toBe(4)
    expect(distinctReceivedCount([])).toBe(0)
  })

  it('leg switch warns only when a QR for the other leg is out', () => {
    expect(qrLegSwitchNeedsWarning('handover', 'return')).toBe(true)
    expect(qrLegSwitchNeedsWarning('return', 'handover')).toBe(true)
    expect(qrLegSwitchNeedsWarning('handover', 'handover')).toBe(false)
    expect(qrLegSwitchNeedsWarning(undefined, 'return')).toBe(false)
  })

  it('expiry is exact and invalid dates never expire the panel', () => {
    const now = Date.parse('2026-12-24T22:00:00Z')
    expect(isQrExpired('2026-12-24T21:59:59Z', now)).toBe(true)
    expect(isQrExpired('2026-12-24T22:00:01Z', now)).toBe(false)
    expect(isQrExpired(undefined, now)).toBe(false)
    expect(isQrExpired('not-a-date', now)).toBe(false)
  })
})

describe('phone offline vs invalid link', () => {
  it('no response means offline + retryable, never invalid', () => {
    expect(classifyInspectError({ code: 'ERR_NETWORK' })).toMatchObject({ kind: 'offline', retryable: true })
    expect(classifyInspectError(new Error('boom'))).toMatchObject({ kind: 'offline', retryable: true })
    expect(classifyInspectError(undefined)).toMatchObject({ kind: 'offline', retryable: true })
  })

  it('400 codes name the real problem and are not retryable', () => {
    const at = (message: string) => classifyInspectError({ response: { status: 400, data: { message } } })
    expect(at('INSPECTION_LINK_INVALID')).toMatchObject({ kind: 'invalidLink', retryable: false })
    expect(at('INVALID_PHOTO')).toMatchObject({ kind: 'invalidPhoto', retryable: false })
    expect(at('INVALID_VIDEO')).toMatchObject({ kind: 'invalidVideo', retryable: false })
    expect(at('UPLOAD_LIMIT')).toMatchObject({ kind: 'uploadLimit', retryable: false })
    expect(at('PROOF_NOT_REQUIRED')).toMatchObject({ kind: 'proofNotRequired', retryable: false })
  })

  it('5xx is transient and retryable', () => {
    expect(classifyInspectError({ response: { status: 503, data: {} } })).toMatchObject({ kind: 'failed', retryable: true })
  })
})

describe('maintenance completion feedback outcomes', () => {
  const schedules = [{ _id: 'next1', nextDueDate: '2027-03-24', nextDueMileage: 60000 }]

  it('ambiguous closes nothing and says so', () => {
    expect(completionFeedbackForWorkOrder({ scheduleMatchAmbiguous: true }, schedules).kind).toBe('ambiguous')
  })

  it('completed with next alarm carries the next schedule for localized due', () => {
    const feedback = completionFeedbackForWorkOrder(
      { completedScheduleId: 'old1', nextScheduleId: 'next1' }, schedules,
    )
    expect(feedback.kind).toBe('nextDue')
    expect(feedback.nextSchedule?._id).toBe('next1')
  })

  it('completed without next alarm and no-match are distinct', () => {
    expect(completionFeedbackForWorkOrder({ completedScheduleId: 'old1' }, schedules).kind).toBe('completedNoNext')
    expect(completionFeedbackForWorkOrder({}, schedules).kind).toBe('noScheduleClosed')
    expect(completionFeedbackForService(null).kind).toBe('completedNoNext')
    expect(completionFeedbackForService(schedules[0]).kind).toBe('nextDue')
  })
})

describe('wiring pins', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')

  it('admin QR: merge helper, distinct count, leg warning, expiry disable, copy link, video removal', () => {
    const admin = read('../admin/src/components/ContractOperations.tsx')
    expect(admin).toContain('mergePhoneMedia')
    expect(admin).toContain('distinctReceivedCount(phoneMedia.filter((m) => m.type === qrLink.type))')
    expect(admin).toContain('qrLegSwitchNeedsWarning')
    expect(admin).toContain('strings.QR_LEG_SWITCH_WARNING')
    expect(admin).toContain('qrExpired')
    expect(admin).toContain('strings.QR_EXPIRED')
    expect(admin).toContain('navigator.clipboard.writeText(qrLink.url)')
    expect(admin).toContain('removedVideoFilesRef.current.add(file)')
    expect(admin).toContain('manualSlotsRef.current.add(slot)')
  })

  it('phone: offline retry screen, 400 summaries, split too-big, date+time expiry', () => {
    const phone = read('../frontend/src/pages/InspectUpload.tsx')
    expect(phone).toContain("classifyInspectError(err).kind === 'offline'")
    expect(phone).toContain('strings.OFFLINE_RETRY')
    expect(phone).toContain('strings.LINK_EXPIRED')
    expect(phone).toContain('strings.PHOTO_TOO_BIG')
    expect(phone).toContain('strings.VIDEO_TOO_BIG')
    expect(phone).not.toContain('strings.TOO_BIG')
    expect(phone).toContain("day: '2-digit', month: '2-digit', year: 'numeric'")
  })

  it('maintenance feedback + fail-closed gates + reverse ManageCash', () => {
    const maint = read('../admin/src/pages/Maintenance.tsx')
    // Work-order surface removed 29 Dec (exact shell): no job dialog,
    // select or service call may come back on the Maintenance page.
    expect(maint).not.toContain('MaintenanceWorkOrderService')
    expect(maint).not.toContain('workOrderDialogOpen')
    expect(maint).not.toContain('strings.WORK_ORDER}')
    expect(maint).toContain('completionFeedbackForService(result.nextSchedule)')
    expect(maint).toContain('const canManageExpenses = !!agencyPermissions?.loaded')
    expect(maint).toContain('AgencyPermission.ManageCash')
    expect(maint).toContain('const canReversePayment = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageCash)')
    const cash = read('../admin/src/pages/CashJournal.tsx')
    expect(cash).toContain('const canManageCash = !!agencyPermissions?.loaded')
    expect(cash).toContain('const canRecordCash = !!agencyPermissions?.loaded')
  })

  it('backend deleteFile drops the pending phone row', () => {
    expect(read('src/controllers/contractOperationController.ts'))
      .toContain('InspectionMediaUpload.deleteMany({ booking: booking._id, file: filename')
  })
})
