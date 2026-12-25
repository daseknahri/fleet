import * as fs from 'node:fs'
import * as path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import { completeProofCheck, resolveInspectionProof } from '../src/utils/inspectionProof'

const M = bookcarsTypes.InspectionProofMode
const leg = (type: bookcarsTypes.InspectionType, photoFiles: string[], videoFiles: string[]) => ({ type, photoFiles, videoFiles })

describe('QR proof UI pilot blockers (24 Dec 2026)', () => {
  it('none mode with reason completes with no inspection rows at all', () => {
    const none = resolveInspectionProof({ contract: { mode: M.None, noneReason: 'owner decision' } })
    expect(completeProofCheck(none, []).ok).toBe(true)
    expect(completeProofCheck(none, [leg(bookcarsTypes.InspectionType.Handover, [], [])]).ok).toBe(true)
  })

  it('none mode without reason names the reason, never a photo', () => {
    const none = resolveInspectionProof({ agency: { inspectionProofMode: M.None } })
    expect(completeProofCheck(none, [])).toEqual({
      ok: false, leg: bookcarsTypes.InspectionType.Handover, reason: 'NONE_REASON_REQUIRED',
    })
  })

  it('other modes with no rows name their real missing proof per leg', () => {
    const videoOnly = resolveInspectionProof({ contract: { mode: M.VideoOnly } })
    expect(completeProofCheck(videoOnly, [])).toEqual({
      ok: false, leg: bookcarsTypes.InspectionType.Handover, reason: 'VIDEO_REQUIRED',
    })
    const photosOnly = resolveInspectionProof({ contract: { mode: M.PhotosOnly } })
    expect(completeProofCheck(photosOnly, [
      leg(bookcarsTypes.InspectionType.Handover, ['photo-h.jpg'], []),
    ])).toEqual({ ok: false, leg: bookcarsTypes.InspectionType.Return, reason: 'PHOTO_REQUIRED' })
    const legacy = resolveInspectionProof({})
    expect(completeProofCheck(legacy, []).ok).toBe(false)
  })

  it('wiring pins: leg-filtered poll, awaited revoke, phone retry, safe-area', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
    const admin = read('../admin/src/components/ContractOperations.tsx')
    expect(admin).toContain('allMedia.filter((item) => item.type === qrLink.type && !item.attached)')
    expect(admin).toContain('await ContractOperationService.revokeInspectionUploadLink')
    expect(admin).toContain('strings.QR_EXPIRES_AT')
    expect(admin).toContain('strings.QR_REISSUE')
    const phone = read('../frontend/src/pages/InspectUpload.tsx')
    expect(phone).toContain('setFailed({ file, kind, slot })')
    expect(phone).toContain('strings.RETRY')
    expect(phone).toContain('strings.EXPIRES_AT')
    expect(read('../frontend/src/assets/css/inspect-upload.css')).toContain('env(safe-area-inset-bottom)')
    const upload = read('src/controllers/inspectionUploadController.ts')
    expect(upload).toContain('distinctProof')
    expect(read('src/controllers/contractOperationController.ts')).toContain('pendingBySlot')
  })
})
