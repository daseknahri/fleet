import * as fs from 'node:fs'
import * as path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  completeProofCheck,
  isInspectionProofMode,
  proofRequirements,
  resolveInspectionProof,
  validNoneReason,
  validateInspectionProof,
} from '../src/utils/inspectionProof'
import { validateInspectionFields } from '../src/utils/contractLifecycle'

const M = bookcarsTypes.InspectionProofMode
const leg = (type: bookcarsTypes.InspectionType, photoFiles: string[], videoFiles: string[]) => ({ type, photoFiles, videoFiles })

describe('inspection proof mode resolution', () => {
  it('contract override beats agency default beats legacy default', () => {
    const both = resolveInspectionProof({
      contract: { mode: M.VideoOnly },
      agency: { inspectionProofMode: M.PhotosOnly },
    })
    expect(both).toMatchObject({ mode: M.VideoOnly, source: 'contract', explicit: true })
    const agency = resolveInspectionProof({ agency: { inspectionProofMode: M.PhotosOnly } })
    expect(agency).toMatchObject({ mode: M.PhotosOnly, source: 'agency', explicit: true })
    const legacy = resolveInspectionProof({})
    expect(legacy).toMatchObject({ mode: M.VideoOnly, source: 'default', explicit: false })
    // Garbage stored values never become a mode.
    expect(resolveInspectionProof({ contract: { mode: 'everything' } }).source).toBe('default')
    expect(isInspectionProofMode('videoOnly')).toBe(true)
    expect(isInspectionProofMode('')).toBe(false)
  })

  it('none carries its reason only when real', () => {
    expect(validNoneReason('  client refused  ')).toBe('client refused')
    expect(validNoneReason('no')).toBeUndefined()
    expect(validNoneReason('')).toBeUndefined()
    expect(validNoneReason(42)).toBeUndefined()
    const state = resolveInspectionProof({ contract: { mode: M.None, noneReason: 'trusted regular, car known' } })
    expect(state.noneReason).toBe('trusted regular, car known')
    const noReason = resolveInspectionProof({ agency: { inspectionProofMode: M.None } })
    expect(noReason.noneReason).toBeUndefined()
    expect(validateInspectionProof(noReason, { photoCount: 0, videoCount: 0 }))
      .toEqual({ ok: false, reason: 'NONE_REASON_REQUIRED' })
  })
})

describe('inspection proof requirements', () => {
  it('explicit modes enforce exactly; un-set default is video (24 Dec ruling)', () => {
    expect(proofRequirements({ mode: M.PhotosAndVideo, explicit: true })).toEqual({ photos: true, video: true })
    expect(proofRequirements({ mode: M.VideoOnly, explicit: true })).toEqual({ photos: false, video: true })
    expect(proofRequirements({ mode: M.PhotosOnly, explicit: true })).toEqual({ photos: true, video: false })
    expect(proofRequirements({ mode: M.None, explicit: true })).toEqual({ photos: false, video: false })
    expect(proofRequirements({ mode: M.VideoOnly, explicit: false })).toEqual({ photos: false, video: true })
  })

  it('video only needs no images; photos only needs no video; extra proof allowed', () => {
    const videoOnly = resolveInspectionProof({ contract: { mode: M.VideoOnly } })
    expect(validateInspectionProof(videoOnly, { photoCount: 0, videoCount: 1 }).ok).toBe(true)
    expect(validateInspectionProof(videoOnly, { photoCount: 3, videoCount: 0 }))
      .toEqual({ ok: false, reason: 'VIDEO_REQUIRED' })
    const photosOnly = resolveInspectionProof({ contract: { mode: M.PhotosOnly } })
    expect(validateInspectionProof(photosOnly, { photoCount: 1, videoCount: 0 }).ok).toBe(true)
    const both = resolveInspectionProof({ contract: { mode: M.PhotosAndVideo } })
    expect(validateInspectionProof(both, { photoCount: 1, videoCount: 0 }))
      .toEqual({ ok: false, reason: 'VIDEO_REQUIRED' })
    expect(validateInspectionProof(both, { photoCount: 0, videoCount: 1 }))
      .toEqual({ ok: false, reason: 'PHOTO_REQUIRED' })
    const none = resolveInspectionProof({ contract: { mode: M.None, noneReason: 'agency decision' } })
    expect(validateInspectionProof(none, { photoCount: 0, videoCount: 0 }).ok).toBe(true)
  })

  it('inspection field validation follows the mode on both legs', () => {
    const videoOnly = resolveInspectionProof({ contract: { mode: M.VideoOnly } })
    expect(validateInspectionFields(
      { odometer: 10, fuelLevel: 50, videoFiles: ['video-a.mp4'] },
      bookcarsTypes.InspectionType.Handover,
      videoOnly,
    ).ok).toBe(true)
    expect(validateInspectionFields(
      { odometer: 10, fuelLevel: 50, photoFiles: ['photo-a.jpg'] },
      bookcarsTypes.InspectionType.Handover,
      videoOnly,
    )).toEqual({ ok: false, reason: 'VIDEO_REQUIRED' })
    const none = resolveInspectionProof({ contract: { mode: M.None, noneReason: 'trusted client' } })
    expect(validateInspectionFields(
      { odometer: 10, fuelLevel: 50 },
      bookcarsTypes.InspectionType.Return,
      none,
    ).ok).toBe(true)
    // No proof state passed: video default, empty leg names video.
    expect(validateInspectionFields(
      { odometer: 10, fuelLevel: 50 },
      bookcarsTypes.InspectionType.Handover,
    )).toEqual({ ok: false, reason: 'VIDEO_REQUIRED' })
  })
})

describe('complete respects proof mode', () => {
  it('both legs must satisfy the mode; failing leg is named', () => {
    const videoOnly = resolveInspectionProof({ agency: { inspectionProofMode: M.VideoOnly } })
    expect(completeProofCheck(videoOnly, [
      leg(bookcarsTypes.InspectionType.Handover, [], ['video-h.mp4']),
      leg(bookcarsTypes.InspectionType.Return, [], ['video-r.mp4']),
    ]).ok).toBe(true)
    expect(completeProofCheck(videoOnly, [
      leg(bookcarsTypes.InspectionType.Handover, [], ['video-h.mp4']),
      leg(bookcarsTypes.InspectionType.Return, ['photo-r.jpg'], []),
    ])).toEqual({ ok: false, leg: bookcarsTypes.InspectionType.Return, reason: 'VIDEO_REQUIRED' })
    const none = resolveInspectionProof({ contract: { mode: M.None, noneReason: 'owner decision' } })
    expect(completeProofCheck(none, [
      leg(bookcarsTypes.InspectionType.Handover, [], []),
      leg(bookcarsTypes.InspectionType.Return, [], []),
    ]).ok).toBe(true)
    const legacy = resolveInspectionProof({})
    expect(completeProofCheck(legacy, [
      leg(bookcarsTypes.InspectionType.Handover, ['photo-h.jpg'], []),
      leg(bookcarsTypes.InspectionType.Return, ['photo-r.jpg'], []),
    ]).ok).toBe(true)
  })
})

describe('proof mode wiring (source pins)', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')

  it('backend: agency setting, contract endpoint, complete + QR gates', () => {
    expect(read('src/models/AgencyReturnSettings.ts')).toContain('inspectionProofMode')
    expect(read('src/models/Booking.ts')).toContain('inspectionProof')
    expect(read('src/controllers/agencyReturnSettingsController.ts')).toContain('A reason is required when inspection proof mode is none')
    const ops = read('src/controllers/contractOperationController.ts')
    expect(ops).toContain('completeProofCheck(proofState, allInspections)')
    expect(ops).toContain('export const updateInspectionProof')
    expect(ops).toContain('validateInspectionFields(body as bookcarsTypes.CreateContractInspectionPayload, type, proofState)')
    const qr = read('src/controllers/inspectionUploadController.ts')
    expect(qr).toContain('proofMode: proofState.mode')
    expect(qr).toContain('PROOF_NOT_REQUIRED')
    expect(read('src/routes/contractOperationRoutes.ts')).toContain('controller.updateInspectionProof')
  })

  it('admin + phone UI adapt to the mode', () => {
    const admin = read('../admin/src/components/ContractOperations.tsx')
    expect(admin).toContain('InspectionProofMode.VideoOnly')
    expect(admin).toContain('proofNeedsPhotos')
    expect(admin).toContain('getInspectionProof')
    expect(read('../admin/src/components/ReturnSettingsForm.tsx')).toContain('inspectionProofMode')
    const phone = read('../frontend/src/pages/InspectUpload.tsx')
    expect(phone).toContain('summary.proofMode')
    expect(phone).toContain('INTRO_VIDEO_ONLY')
    expect(phone).toContain('PROOF_NONE_TITLE')
  })
})
