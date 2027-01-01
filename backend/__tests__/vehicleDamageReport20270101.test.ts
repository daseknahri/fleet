import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as bookcarsTypes from ':bookcars-types'
import { buildVehicleDamageReport } from '../src/utils/vehicleDamageReport'
import { maskMoneyForRole } from '../src/utils/moneyMasking'

// Vehicle damage report (1 Jan 2027): handover-vs-return zone diff
// + damage charges/devis summary. Evidence read-model only.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const Z = bookcarsTypes.DamageZone
const insp = (type: bookcarsTypes.InspectionType, extra: object = {}) => ({
  type, occurredAt: new Date('2027-01-01T10:00:00Z'), ...extra,
})
const handover = insp(bookcarsTypes.InspectionType.Handover, {
  odometer: 100000, fuelLevel: 80, damageZones: [Z.Left, Z.Front], damageNote: 'rayure porte',
  photoFiles: ['a.jpg'], checklist: { spareWheelAndTools: true, radio: true },
})

describe('vehicle damage report', () => {
  it('awaiting handover / awaiting return states', () => {
    expect(buildVehicleDamageReport({ inspections: [], charges: [] }).status).toBe('awaiting-handover')
    const r = buildVehicleDamageReport({ inspections: [handover], charges: [] })
    expect(r.status).toBe('awaiting-return')
    expect(r.zones.preExisting).toEqual(['front', 'left'])
    expect(r.handover?.photoCount).toBe(1)
  })

  it('new zones at return are the diff, pre-existing never blamed', () => {
    const r = buildVehicleDamageReport({
      inspections: [handover, insp(bookcarsTypes.InspectionType.Return, {
        occurredAt: new Date('2027-01-03T10:00:00Z'), odometer: 100250, fuelLevel: 60,
        damageZones: [Z.Front, Z.Rear, Z.Glass], damageNote: 'rayure porte',
        checklist: { spareWheelAndTools: false, radio: true },
      })],
      charges: [],
    })
    expect(r.status).toBe('new-damage')
    expect(r.zones.newAtReturn).toEqual(['rear', 'glass'])
    expect(r.zones.stillPresent).toEqual(['front'])
    expect(r.zones.noLongerMarked).toEqual(['left'])
    expect(r.noteChanged).toBe(false)
    expect(r.drivenKm).toBe(250)
    expect(r.fuelDelta).toBe(-20)
    expect(r.checklistChanges).toEqual([{ key: 'spareWheelAndTools', handover: true, return: false }])
  })

  it('same zones and note = no new damage; changed note alone flags', () => {
    const same = buildVehicleDamageReport({
      inspections: [handover, insp(bookcarsTypes.InspectionType.Return, { damageZones: [Z.Left], damageNote: 'rayure porte' })],
      charges: [],
    })
    expect(same.status).toBe('no-new-damage')
    const noted = buildVehicleDamageReport({
      inspections: [handover, insp(bookcarsTypes.InspectionType.Return, { damageZones: [Z.Left], damageNote: 'pare-brise fissure' })],
      charges: [],
    })
    expect(noted.status).toBe('new-damage')
    expect(noted.noteChanged).toBe(true)
  })

  it('legacy inspections without zones read clean', () => {
    const r = buildVehicleDamageReport({
      inspections: [insp(bookcarsTypes.InspectionType.Handover), insp(bookcarsTypes.InspectionType.Return)],
      charges: [],
    })
    expect(r.status).toBe('no-new-damage')
    expect(r.zones).toEqual({ preExisting: [], newAtReturn: [], stillPresent: [], noLongerMarked: [] })
    expect(r.drivenKm).toBeUndefined()
  })

  it('damage charges totalled by status/currency, other types excluded', () => {
    const charge = (extra: object) => ({
      type: bookcarsTypes.ContractChargeType.Damage, reason: 'x', amount: 100,
      currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved, ...extra,
    })
    const r = buildVehicleDamageReport({
      inspections: [handover],
      charges: [
        charge({ amount: 300 }),
        charge({ amount: 150.5, settledAt: new Date() }),
        charge({ amount: 200, status: bookcarsTypes.ApprovalDecision.Pending }),
        charge({ amount: 999, type: bookcarsTypes.ContractChargeType.Fuel }),
      ],
      bookingDamage: { devisAmount: 1200, clientLiability: 1000, recordedAt: new Date(), depositHoldStatus: 'held' },
    })
    expect(r.charges).toHaveLength(3)
    expect(r.chargeTotals).toContainEqual({ status: 'approved', currency: 'MAD', amount: 450.5, count: 2 })
    expect(r.chargeTotals).toContainEqual({ status: 'pending', currency: 'MAD', amount: 200, count: 1 })
    expect(r.devis?.clientLiability).toBe(1000)
  })

  it('open disputes counted, resolved ones not', () => {
    const r = buildVehicleDamageReport({
      inspections: [{ ...handover, dispute: { raisedAt: new Date() } }],
      charges: [{
        type: bookcarsTypes.ContractChargeType.Damage, reason: 'x', amount: 1, currency: 'MAD',
        status: bookcarsTypes.ApprovalDecision.Pending, dispute: { raisedAt: new Date(), resolvedAt: new Date() },
      }],
    })
    expect(r.openDisputes).toBe(1)
  })

  it('mechanic mask strips every money amount from the report', () => {
    const r = buildVehicleDamageReport({
      inspections: [handover],
      charges: [{
        type: bookcarsTypes.ContractChargeType.Damage, reason: 'x', amount: 300, currency: 'MAD',
        status: bookcarsTypes.ApprovalDecision.Approved,
      }],
      bookingDamage: { devisAmount: 1200, clientLiability: 1000, recordedAt: new Date() },
    })
    const masked = maskMoneyForRole(r as unknown as Record<string, unknown>, bookcarsTypes.AgencyRole.Mechanic)
    const json = JSON.stringify(masked)
    expect(json).not.toContain('"amount"')
    expect(json).not.toContain('"devisAmount"')
    expect(json).not.toContain('"clientLiability"')
  })

  it('route, service and UI are wired, labels in 4 languages', () => {
    expect(read('backend/src/config/contractOperationRoutes.config.ts')).toContain('damage-report')
    expect(read('backend/src/routes/contractOperationRoutes.ts')).toContain('controller.damageReport')
    expect(read('admin/src/services/ContractOperationService.ts')).toContain('damage-report')
    expect(read('admin/src/components/ContractOperations.tsx')).toContain('data-testid="damage-report"')
    const lang = read('admin/src/lang/contract-operations.ts')
    expect(lang.match(/DAMAGE_REPORT:/g)).toHaveLength(4)
    expect(lang.match(/DAMAGE_NEW_ZONES:/g)).toHaveLength(4)
  })
})
