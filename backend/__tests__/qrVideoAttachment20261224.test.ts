import * as fs from 'node:fs'
import * as path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  completeProofCheck,
  proofRequirements,
  resolveInspectionProof,
  validateInspectionProof,
} from '../src/utils/inspectionProof'

const M = bookcarsTypes.InspectionProofMode
const leg = (type: bookcarsTypes.InspectionType, photoFiles: string[], videoFiles: string[]) => ({ type, photoFiles, videoFiles })
const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')

describe('QR video default + attachment persistence (24 Dec 2026)', () => {
  it('video is the default when nothing is set; explicit settings win', () => {
    expect(resolveInspectionProof({}))
      .toMatchObject({ mode: M.VideoOnly, source: 'default', explicit: false })
    expect(resolveInspectionProof({ agency: { inspectionProofMode: M.PhotosOnly } }))
      .toMatchObject({ mode: M.PhotosOnly, source: 'agency', explicit: true })
    expect(resolveInspectionProof({ contract: { mode: M.PhotosAndVideo }, agency: { inspectionProofMode: M.VideoOnly } }))
      .toMatchObject({ mode: M.PhotosAndVideo, source: 'contract', explicit: true })
    expect(proofRequirements({ mode: M.VideoOnly, explicit: false }))
      .toEqual({ photos: false, video: true })
  })

  it('default asks video, grandfathers photo-only legs, names VIDEO_REQUIRED when empty', () => {
    const def = resolveInspectionProof({})
    expect(validateInspectionProof(def, { photoCount: 0, videoCount: 1 }).ok).toBe(true)
    // In-flight contract filmed/photographed under the old rule.
    expect(validateInspectionProof(def, { photoCount: 3, videoCount: 0 }).ok).toBe(true)
    expect(validateInspectionProof(def, { photoCount: 0, videoCount: 0 }))
      .toEqual({ ok: false, reason: 'VIDEO_REQUIRED' })
    expect(completeProofCheck(def, [
      leg(bookcarsTypes.InspectionType.Handover, [], ['video-h.mp4']),
      leg(bookcarsTypes.InspectionType.Return, ['photo-r.jpg'], []),
    ]).ok).toBe(true)
    expect(completeProofCheck(def, [
      leg(bookcarsTypes.InspectionType.Handover, [], ['video-h.mp4']),
    ])).toEqual({ ok: false, leg: bookcarsTypes.InspectionType.Return, reason: 'VIDEO_REQUIRED' })
  })

  it('bug pins: pending media loads on refresh, saved videos render a Watch player', () => {
    const admin = read('../admin/src/components/ContractOperations.tsx')
    // Reload (F5) fetches phone media even with no QR panel open.
    expect(admin).toContain('ContractOperationService.listPendingInspectionMedia(bookingId, supplierId).catch(() => [])')
    expect(admin).toContain('setPhoneMedia(media)')
    // Saved inspection videos are listed with the inline player,
    // including on a completed contract (no lifecycle gate here).
    expect(admin).toContain('(x.videoFiles || []).map((file) => renderVideo(file, false))')
    expect(admin).toContain('strings.WATCH_VIDEO')
    expect(admin).toContain('<video src={watchVideo.url} controls playsInline')
    // Pending block survives refresh and deletes only after confirm,
    // awaited so a refusal keeps the row.
    expect(admin).toContain('strings.PHONE_RECEIVED_PENDING')
    expect(admin).toContain('strings.VIDEO_DELETE_CONFIRM')
    expect(admin).toContain('await ContractOperationService.deleteFile(bookingId, file, supplierId)')
    // Revoking the QR never hides received proof.
    expect(admin).not.toContain('setPhoneMedia([])\n                        } catch')
    // Attachments block counts videos (never "No attachments" with a video).
    expect(admin).toContain('!videoFiles.length && !phoneMedia.some')
  })

  it('bug pins: server list carries metadata, duplicate upload is one proof', () => {
    const upload = read('src/controllers/inspectionUploadController.ts')
    // List returns attached rows too, with size/time/source for the UI.
    expect(upload).toContain('attached: Boolean(m.attachedInspection)')
    expect(upload).toContain('sizeBytes: m.sizeBytes')
    expect(upload).not.toContain("attachedInspection: { $exists: false } }).sort({ createdAt: 1 }).lean()\n    res.json(media.map")
    // Same bytes re-sent return the existing attachment.
    expect(upload).toContain("crypto.createHash('sha256')")
    expect(upload).toContain('duplicate: true')
    expect(upload).toContain("source: 'qr'")
    const phone = read('../frontend/src/pages/InspectUpload.tsx')
    expect(phone).toContain('summary.proofMode || bookcarsTypes.InspectionProofMode.VideoOnly')
  })
})
