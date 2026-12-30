import * as bookcarsTypes from ':bookcars-types'
import strings from '@/lang/contract-operations'

/** Localized label for a damage zone (29 Dec 2026, parity #24). */
export const damageZoneLabel = (zone: bookcarsTypes.DamageZone): string => ({
  [bookcarsTypes.DamageZone.Front]: strings.DAMAGE_ZONE_FRONT,
  [bookcarsTypes.DamageZone.Rear]: strings.DAMAGE_ZONE_REAR,
  [bookcarsTypes.DamageZone.Left]: strings.DAMAGE_ZONE_LEFT,
  [bookcarsTypes.DamageZone.Right]: strings.DAMAGE_ZONE_RIGHT,
  [bookcarsTypes.DamageZone.Roof]: strings.DAMAGE_ZONE_ROOF,
  [bookcarsTypes.DamageZone.Interior]: strings.DAMAGE_ZONE_INTERIOR,
  [bookcarsTypes.DamageZone.Wheels]: strings.DAMAGE_ZONE_WHEELS,
  [bookcarsTypes.DamageZone.Glass]: strings.DAMAGE_ZONE_GLASS,
}[zone] || zone)
