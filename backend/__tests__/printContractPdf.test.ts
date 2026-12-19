import { renderPrintContractPdf } from '../src/utils/printContractPdf'

describe('printContractPdf (checkpoint contract)', () => {
  it('renders FR/AR A4 PDF with driver/car/insurance/deposit', async () => {
    const bytes = await renderPrintContractPdf({
      reference: 'GA-TEST-1', generatedAt: new Date('2026-12-19T18:45:00Z'), status: 'confirmed',
      agency: { name: 'Auto Service Tanger', phone: '0665671263' },
      driver: { fullName: 'Test Driver', cinNumber: 'K123456', licenseNumber: '12/345' },
      car: { make: 'Dacia', model: 'Logan', year: 2023, licensePlate: '12345-A-40' },
      rental: { from: new Date('2026-12-19T19:00:00Z'), to: new Date('2026-12-22T19:00:00Z'), rentalTotal: 900, currency: 'MAD', depositAmount: 5000, depositMethod: 'cash', insuranceType: 'tousRisques', franchiseAmount: 5000 },
      qrPayload: 'GA-CONTRACT:GA-TEST-1:test',
    })
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
    expect(bytes.length).toBeGreaterThan(50000)
  })

  it('missing checkpoint fields render blank lines, never throw', async () => {
    const bytes = await renderPrintContractPdf({
      reference: 'GA-TEST-2', generatedAt: new Date(), agency: {}, driver: {}, car: {},
      rental: { from: new Date(), to: new Date(), currency: 'MAD' }, qrPayload: 'GA-CONTRACT:GA-TEST-2:test',
    })
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
  })
})
