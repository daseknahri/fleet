import { createInspectionUploadToken, newInspectionUploadNonce, parseInspectionUploadToken } from '../src/utils/inspectionUploadToken'
import { contentMatchesExtension, detectFileType } from '../src/utils/fileContent'
import { validateInspectionFields } from '../src/utils/contractLifecycle'
import * as bookcarsTypes from ':bookcars-types'

describe('guided QR inspection upload', () => {
  it('token round-trips booking + leg and rejects tampering', () => {
    const nonce = newInspectionUploadNonce()
    const { token, expiresAt } = createInspectionUploadToken('6b2bf2193c907b1743e55326', 'return', nonce)
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now())
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * 60 * 60 * 1000 + 1000)
    const parsed = parseInspectionUploadToken(token)
    expect(parsed?.bookingId).toBe('6b2bf2193c907b1743e55326')
    expect(parsed?.type).toBe('return')
    expect(parsed?.nonce).toBe(nonce)
    // Leg swap and garbage never validate.
    expect(parseInspectionUploadToken(token.replace('.return.', '.handover.'))).toBeNull()
    expect(parseInspectionUploadToken('nonsense')).toBeNull()
    expect(parseInspectionUploadToken('')).toBeNull()
  })

  it('detects mp4/mov/webm by content, rejects renamed text', () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)])
    const mov = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypqt  '), Buffer.alloc(16)])
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16)])
    expect(detectFileType(mp4)).toBe('mp4')
    expect(detectFileType(mov)).toBe('mov')
    expect(detectFileType(webm)).toBe('webm')
    expect(contentMatchesExtension(mp4, '.mp4')).toBe(true)
    expect(contentMatchesExtension(mp4, '.jpg')).toBe(false)
    expect(contentMatchesExtension(Buffer.from('hello video'), '.mp4')).toBe(false)
  })

  it('inspection validation carries videoFiles and rejects unsafe names', () => {
    const ok = validateInspectionFields({
      odometer: 123,
      fuelLevel: 50,
      photos: [{ slot: bookcarsTypes.InspectionPhotoSlot.Front, file: 'photo-a.jpg' }],
      videoFiles: ['video-b.mp4'],
    }, bookcarsTypes.InspectionType.Handover)
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.value.videoFiles).toEqual(['video-b.mp4'])
    const bad = validateInspectionFields({
      odometer: 123,
      fuelLevel: 50,
      photoFiles: ['photo-a.jpg'],
      videoFiles: ['../evil.mp4'],
    }, bookcarsTypes.InspectionType.Handover)
    expect(bad.ok).toBe(false)
  })
})
