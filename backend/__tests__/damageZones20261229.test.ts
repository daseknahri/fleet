import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as bookcarsTypes from ':bookcars-types'
import { validateInspectionFields } from '../src/utils/contractLifecycle'

// Damage zones (29 Dec 2026, parity #24): tap-to-mark zones on the
// handover/return inspection, next to the free-text damage note.
// Evidence metadata only: franchise/devis/deposit settlement is
// untouched, legacy inspections without zones read as before.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const Z = bookcarsTypes.DamageZone
// Explicit none-proof so the pure validator does not demand media.
const noProof = {
  mode: bookcarsTypes.InspectionProofMode.None,
  source: 'contract' as const,
  explicit: true,
  noneReason: 'trusted regular, car known',
}
const base = { odometer: 1000, fuelLevel: 80 }

describe('damage zones validation', () => {
  it('enum is the fixed 8-zone set', () => {
    expect(Object.values(Z)).toEqual([
      'front', 'rear', 'left', 'right', 'roof', 'interior', 'wheels', 'glass',
    ])
  })

  it('legacy payload without zones stays valid and stores no zones', () => {
    const r = validateInspectionFields({ ...base }, bookcarsTypes.InspectionType.Handover, noProof)
    expect(r.ok).toBe(true)
    if (r.ok) {
 expect(r.value.damageZones).toBeUndefined() 
}
  })

  it('empty and null zones mean absent (legacy shape)', () => {
    for (const damageZones of [[], null]) {
      const r = validateInspectionFields(
        { ...base, damageZones } as never,
        bookcarsTypes.InspectionType.Return,
        noProof,
      )
      expect(r.ok).toBe(true)
      if (r.ok) {
 expect(r.value.damageZones).toBeUndefined() 
}
    }
  })

  it('valid zones pass through, duplicates collapse', () => {
    const r = validateInspectionFields(
      { ...base, damageZones: [Z.Front, Z.Left, Z.Front, Z.Glass] },
      bookcarsTypes.InspectionType.Return,
      noProof,
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
 expect(r.value.damageZones).toEqual(['front', 'left', 'glass']) 
}
  })

  it('all 8 zones accepted at the cap', () => {
    const r = validateInspectionFields(
      { ...base, damageZones: Object.values(Z) },
      bookcarsTypes.InspectionType.Handover,
      noProof,
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
 expect(r.value.damageZones).toHaveLength(8) 
}
  })

  it('unknown zone, non-array, non-string and over-cap are INVALID_DAMAGE_ZONE', () => {
    const bad: unknown[] = [
      ['bumper'],
      ['front', 'trunk'],
      'front',
      [42],
      [null],
      [...Object.values(Z), Z.Front],
    ]
    for (const damageZones of bad) {
      const r = validateInspectionFields(
        { ...base, damageZones } as never,
        bookcarsTypes.InspectionType.Handover,
        noProof,
      )
      expect(r).toEqual({ ok: false, reason: 'INVALID_DAMAGE_ZONE' })
    }
  })
})

describe('damage zones wiring (source contracts)', () => {
  it('model, env and shared types carry the additive optional field', () => {
    expect(read('backend/src/models/ContractInspection.ts'))
      .toContain('damageZones: [{ type: String, enum: Object.values(bookcarsTypes.DamageZone) }]')
    expect(read('backend/src/config/env.config.ts'))
      .toContain('damageZones?: bookcarsTypes.DamageZone[]')
    const types = read('packages/bookcars-types/index.ts')
    expect(types).toContain('export enum DamageZone')
    expect(types.match(/damageZones\?: DamageZone\[\]/g)).toHaveLength(2)
  })

  it('controller answers unknown zones with the plain 400 code and maps zones to snapshot/print', () => {
    const c = read('backend/src/controllers/contractOperationController.ts')
    expect(c).toContain("code === 'INVALID_DAMAGE_ZONE'")
    expect(c).toContain("res.status(400).send('INVALID_DAMAGE_ZONE')")
    expect(c).toContain('damageZones: x.damageZones')
    expect(c).toContain('damageZones: handover.damageZones')
    expect(c).toContain('damageZones: returnInsp.damageZones')
    // Money truth untouched: no settlement/franchise code reads zones.
    expect(c.match(/damageZones/g)).toHaveLength(6) // 3 mappings x2
  })

  it('snapshot and print lines show zones only when present (legacy unchanged)', () => {
    expect(read('backend/src/utils/contractSnapshotPdf.ts'))
      .toContain("x.damageZones?.length ? ` | zones ${x.damageZones.join(',')}` : ''")
    const print = read('backend/src/utils/printContractPdf.ts')
    expect(print).toContain('input.handover.damageZones?.length')
    expect(print).toContain('input.returnInspection.damageZones?.length')
  })

  it('picker is tap-to-mark in the one inspection form, 44px, aria-pressed', () => {
    const picker = read('admin/src/components/DamageZonePicker.tsx')
    expect(picker).toContain('aria-pressed={selected}')
    expect(picker).toContain('minHeight: 44')
    expect(picker).toContain('role="group"')
    const ops = read('admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('<DamageZonePicker value={damageZones} onChange={setDamageZones} disabled={busy} />')
    expect(ops).toContain('damageZones: damageZones.length ? damageZones : undefined')
    expect(ops).toContain('setDamageZones([])')
    // Saved zones render localized on the inspection detail list.
    expect(ops).toContain('x.damageZones.map((zone) => damageZoneLabel(zone))')
    expect(ops).toContain('strings.DAMAGE_ZONE_INVALID')
    // No second door: the picker is used in exactly this one surface.
    expect(ops.match(/<DamageZonePicker/g)).toHaveLength(1)
  })

  it('i18n keys exist in all 4 languages with Arabic zone names', () => {
    const lang = read('admin/src/lang/contract-operations.ts')
    const keys = [
      'DAMAGE_ZONES', 'DAMAGE_ZONES_HELP', 'DAMAGE_ZONE_FRONT', 'DAMAGE_ZONE_REAR',
      'DAMAGE_ZONE_LEFT', 'DAMAGE_ZONE_RIGHT', 'DAMAGE_ZONE_ROOF',
      'DAMAGE_ZONE_INTERIOR', 'DAMAGE_ZONE_WHEELS', 'DAMAGE_ZONE_GLASS',
      'DAMAGE_ZONE_INVALID',
    ]
    for (const key of keys) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))).toHaveLength(4)
    }
    for (const ar of ['الأمام', 'الخلف', 'اليسار', 'اليمين', 'السقف', 'الداخلية', 'العجلات', 'الزجاج']) {
      expect(lang).toContain(ar)
    }
    expect(lang).toContain("DAMAGE_ZONE_FRONT: 'Avant'")
    expect(lang).toContain("DAMAGE_ZONE_REAR: 'Arrière'")
  })
})
