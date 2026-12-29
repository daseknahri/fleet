import React from 'react'
import { Button, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import strings from '@/lang/contract-operations'
import { damageZoneLabel } from '@/utils/damageZones'

/**
 * Damage zones (29 Dec 2026, parity #24): tap-to-mark where the
 * handover/return damage sits, next to the free-text damage note in
 * the one existing inspection form. Evidence metadata only - zones
 * never move money. Toggle chips, at least 44px tall, logical layout
 * so Arabic RTL mirrors without a second code path.
 */
const ZONES: bookcarsTypes.DamageZone[] = [
  bookcarsTypes.DamageZone.Front,
  bookcarsTypes.DamageZone.Rear,
  bookcarsTypes.DamageZone.Left,
  bookcarsTypes.DamageZone.Right,
  bookcarsTypes.DamageZone.Roof,
  bookcarsTypes.DamageZone.Interior,
  bookcarsTypes.DamageZone.Wheels,
  bookcarsTypes.DamageZone.Glass,
]


interface Props {
  value: bookcarsTypes.DamageZone[]
  onChange: React.Dispatch<React.SetStateAction<bookcarsTypes.DamageZone[]>>
  disabled?: boolean
}

const DamageZonePicker = ({ value, onChange, disabled }: Props) => {
  const toggle = (zone: bookcarsTypes.DamageZone) => {
    // Functional update: two fast taps must not lose the first zone.
    onChange((prev) => (prev.includes(zone) ? prev.filter((z) => z !== zone) : [...prev, zone]))
  }
  return (
    <div>
      <Typography variant="subtitle2" component="h4">{strings.DAMAGE_ZONES}</Typography>
      <Typography variant="caption" color="text.secondary" display="block">{strings.DAMAGE_ZONES_HELP}</Typography>
      <div
        role="group"
        aria-label={strings.DAMAGE_ZONES}
        style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(76px, 1fr))', marginTop: 4 }}
      >
        {ZONES.map((zone) => {
          const selected = value.includes(zone)
          const label = damageZoneLabel(zone)
          return (
            <Button
              key={zone}
              type="button"
              variant={selected ? 'contained' : 'outlined'}
              color={selected ? 'warning' : 'inherit'}
              disabled={disabled}
              aria-pressed={selected}
              aria-label={`${strings.DAMAGE_ZONES}: ${label}`}
              onClick={() => toggle(zone)}
              sx={{ minHeight: 44, minWidth: 44, textTransform: 'none', paddingInline: 1 }}
            >
              {label}
            </Button>
          )
        })}
      </div>
    </div>
  )
}

export default DamageZonePicker
