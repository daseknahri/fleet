import { describe, expect, test } from '@jest/globals'
import { renderContractSnapshotPdf } from '../src/utils/contractSnapshotPdf'

// Wave D — handover signature pad: the contract snapshot PDF embeds
// the signature captured at handover when there is no online
// signature, and a corrupt signature image degrades to text-only
// instead of failing snapshot generation.
const baseInput = {
  reference: 'GA-TEST-1',
  rentalTotal: 1500,
  currency: 'MAD',
  inspections: [
    { type: 'handover', occurredAt: new Date('2026-12-11T10:00:00.000Z'), odometer: 10000, fuelLevel: 80 },
    { type: 'return', occurredAt: new Date('2026-12-14T10:00:00.000Z'), odometer: 10400, fuelLevel: 75 },
  ],
  charges: [],
  stampRequested: false,
  qrPayload: 'GA-TEST-1',
  generatedAt: new Date('2026-12-14T11:00:00.000Z'),
}

// 1x1 transparent PNG.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

describe('contract snapshot handover signature (Wave D)', () => {
  test('renders a PDF carrying the handover signature image', async () => {
    const withSignature = await renderContractSnapshotPdf({
      ...baseInput,
      handoverSignature: { signedAt: new Date('2026-12-11T10:05:00.000Z') },
      signatureImage: PNG_1X1,
    })
    const withoutSignature = await renderContractSnapshotPdf({ ...baseInput })
    expect(withSignature.subarray(0, 4).toString()).toBe('%PDF')
    expect(withSignature.length).toBeGreaterThan(withoutSignature.length)
  })

  test('corrupt signature bytes degrade to a valid text-only PDF', async () => {
    const bytes = await renderContractSnapshotPdf({
      ...baseInput,
      handoverSignature: { signedAt: new Date('2026-12-11T10:05:00.000Z') },
      signatureImage: Buffer.from('not an image'),
    })
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
  })

  test('online signature still renders (no regression)', async () => {
    const bytes = await renderContractSnapshotPdf({
      ...baseInput,
      onlineSignature: { signedAt: new Date('2026-12-10T09:00:00.000Z'), contentHash: 'abc123' },
      signatureImage: PNG_1X1,
    })
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
  })
})
