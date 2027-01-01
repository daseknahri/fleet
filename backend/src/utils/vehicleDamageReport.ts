import * as bookcarsTypes from ':bookcars-types'

/**
 * Vehicle damage report (1 Jan 2027): one read-model comparing the
 * handover and return inspections, so "what damage is new?" is
 * answered in one place instead of by eyeballing two inspection
 * rows. Evidence only - it never moves money: damage charges and
 * the devis/franchise leg keep their existing doors, this report
 * only summarises them next to the zone diff.
 */

export interface DamageReportInspectionInput {
  _id?: unknown
  type: bookcarsTypes.InspectionType
  occurredAt?: Date | string
  odometer?: number
  fuelLevel?: number
  condition?: string
  damageNote?: string
  damageZones?: bookcarsTypes.DamageZone[]
  photoFiles?: string[]
  photos?: { slot: string, file: string }[]
  videoFiles?: string[]
  signatureFile?: string
  checklist?: bookcarsTypes.InspectionChecklist
  dispute?: { raisedAt?: Date | string, resolvedAt?: Date | string }
  createdAt?: Date | string
}

export interface DamageReportChargeInput {
  _id?: unknown
  type: bookcarsTypes.ContractChargeType
  reason: string
  amount: number
  currency: string
  status: bookcarsTypes.ApprovalDecision
  settledAt?: Date | string
  dispute?: { raisedAt?: Date | string, resolvedAt?: Date | string }
  createdAt?: Date | string
}

const zoneOrder = Object.values(bookcarsTypes.DamageZone)
const sortedZones = (zones?: bookcarsTypes.DamageZone[]): bookcarsTypes.DamageZone[] =>
  zoneOrder.filter((zone) => (zones || []).includes(zone))

const latestOf = (
  inspections: DamageReportInspectionInput[],
  type: bookcarsTypes.InspectionType,
): DamageReportInspectionInput | undefined => inspections
  .filter((x) => x.type === type)
  .sort((a, b) => new Date(a.occurredAt || a.createdAt || 0).getTime() - new Date(b.occurredAt || b.createdAt || 0).getTime())
  .slice(-1)[0]

const summarise = (x?: DamageReportInspectionInput): bookcarsTypes.VehicleDamageReportInspection | undefined => (x ? {
  occurredAt: x.occurredAt ? new Date(x.occurredAt) : undefined,
  odometer: x.odometer,
  fuelLevel: x.fuelLevel,
  condition: x.condition || undefined,
  damageNote: x.damageNote || undefined,
  damageZones: sortedZones(x.damageZones),
  photoCount: (x.photoFiles?.length || 0) + (x.photos?.length || 0),
  videoCount: x.videoFiles?.length || 0,
  signed: !!x.signatureFile,
  checklist: x.checklist,
} : undefined)

const openDispute = (x?: { dispute?: { raisedAt?: Date | string, resolvedAt?: Date | string } }): boolean =>
  !!x?.dispute?.raisedAt && !x.dispute.resolvedAt

export const buildVehicleDamageReport = (input: {
  inspections: DamageReportInspectionInput[]
  charges: DamageReportChargeInput[]
  bookingDamage?: bookcarsTypes.BookingDamage
}): bookcarsTypes.VehicleDamageReport => {
  const handover = latestOf(input.inspections, bookcarsTypes.InspectionType.Handover)
  const returned = latestOf(input.inspections, bookcarsTypes.InspectionType.Return)
  const before = sortedZones(handover?.damageZones)
  const after = sortedZones(returned?.damageZones)
  const newAtReturn = after.filter((zone) => !before.includes(zone))
  const stillPresent = after.filter((zone) => before.includes(zone))
  const noLongerMarked = before.filter((zone) => !after.includes(zone))
  const noteChanged = !!returned
    && (returned.damageNote || '').trim() !== (handover?.damageNote || '').trim()
    && !!(returned.damageNote || '').trim()

  const status: bookcarsTypes.VehicleDamageReportStatus = !handover
    ? 'awaiting-handover'
    : !returned
      ? 'awaiting-return'
      : newAtReturn.length || noteChanged
        ? 'new-damage'
        : 'no-new-damage'

  const damageCharges = input.charges
    .filter((charge) => charge.type === bookcarsTypes.ContractChargeType.Damage)
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())

  const totals = new Map<string, bookcarsTypes.VehicleDamageReportChargeTotal>()
  for (const charge of damageCharges) {
    const key = `${charge.status}|${charge.currency}`
    const row = totals.get(key) || { status: charge.status, currency: charge.currency, amount: 0, count: 0 }
    row.amount = Math.round((row.amount + Number(charge.amount || 0)) * 100) / 100
    row.count += 1
    totals.set(key, row)
  }

  const checklistKeys: (keyof bookcarsTypes.InspectionChecklist)[] = ['spareWheelAndTools', 'radio', 'washed']
  const checklistChanges = checklistKeys
    .filter((key) => handover?.checklist?.[key] !== undefined || returned?.checklist?.[key] !== undefined)
    .filter((key) => handover?.checklist?.[key] !== returned?.checklist?.[key])
    .map((key) => ({ key, handover: handover?.checklist?.[key], return: returned?.checklist?.[key] }))

  return {
    status,
    handover: summarise(handover),
    return: summarise(returned),
    zones: { preExisting: before, newAtReturn, stillPresent, noLongerMarked },
    noteChanged,
    drivenKm: handover?.odometer !== undefined && returned?.odometer !== undefined
      ? returned.odometer - handover.odometer
      : undefined,
    fuelDelta: handover?.fuelLevel !== undefined && returned?.fuelLevel !== undefined
      ? returned.fuelLevel - handover.fuelLevel
      : undefined,
    checklistChanges,
    charges: damageCharges.map((charge) => ({
      id: charge._id ? String(charge._id) : undefined,
      reason: charge.reason,
      amount: charge.amount,
      currency: charge.currency,
      status: charge.status,
      settled: !!charge.settledAt,
    })),
    chargeTotals: [...totals.values()],
    devis: input.bookingDamage?.recordedAt ? {
      devisAmount: input.bookingDamage.devisAmount,
      mechanicName: input.bookingDamage.mechanicName,
      excluded: input.bookingDamage.excluded,
      clientLiability: input.bookingDamage.clientLiability,
      depositHoldStatus: input.bookingDamage.depositHoldStatus,
      recordedAt: input.bookingDamage.recordedAt,
      note: input.bookingDamage.note,
    } : undefined,
    openDisputes: input.inspections.filter(openDispute).length + damageCharges.filter(openDispute).length,
  }
}
