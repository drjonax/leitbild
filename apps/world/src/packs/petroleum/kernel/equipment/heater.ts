// The condensate heater HX-6 (PRC, case-RC-47; interface by SE, xbuild 2026-12-12-s2, plan-RC-47 as narrowed by REL).
// An algebraic duty element, not an F2 node: the duty is the point's `op01-field-hot-reference#fieldEquipment` duty_W
// (the TIC is cut), and the stream from 20LV5001 enters 20VA002 as component flows with h_in + duty (OE-01, OE-02: its
// phase state upstream does not enter the balance). No PH flash (parked). The trip (interfaces-rc53): the safety node's
// `trip` demand on OP01.S.20HA5001 (SB and SBE effects of `20HA5001-inlet-valve-closed`) sets the duty to 0 from its
// release scan on; latched, no reset in S2. The element-TSHH row is bound not evaluated (REL plan-rc53).
import { one } from '../../blocks/reader.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import { absentValue, unsupported } from '../unsupported.ts'

export interface Heater { readonly heaterTag: string; readonly duty_W: number }

/** The heated stream into 20VA002: the inlet's component flows, enthalpy flow plus the duty. */
export interface HeaterOutlet { readonly flow: InventoryFlow; readonly duty_W: number }

/** The heater at `pointId`: `op01-field-hot-reference#fieldEquipment[tag=<heaterTag>,pointId=<pointId>].duty_W`. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOf = (heaterTag: string, pointId: string): Heater => {
  const row = one(op01FieldHotReference.get('fieldEquipment'), e => e.tag === heaterTag && e.pointId === pointId, `op01-field-hot-reference#fieldEquipment[tag=${heaterTag},pointId=${pointId}]`) as { readonly duty_W?: unknown }
  if (typeof row.duty_W !== 'number') return absentValue(`op01-field-hot-reference#fieldEquipment[tag=${heaterTag}]`, 'duty_W', pointId)
  return { heaterTag, duty_W: row.duty_W }
}

/** `drawnShare`: where the layer upstream runs empty (inventory-f2.ts), the duty falls with the flow, so that no heat goes
 * into a stream that isn't there. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOutlet = (heater: Heater, inlet: InventoryFlow, drawnShare = 1): HeaterOutlet => {
  const duty_W = heater.duty_W * drawnShare
  return { flow: { component_mol_per_s: inlet.component_mol_per_s, enthalpy_W: inlet.enthalpy_W + duty_W }, duty_W }
}

/** The heater's trip state: `trippedAt_s`, the release scan of the first trip demand (undefined: running). */
export interface HeaterTrip { readonly heaterTag: string; readonly trippedAt_s?: number | undefined }

/** The heater at `t_s`: duty 0 from `trip.trippedAt_s` on (a scan instant, so the step is at a restart point). */
// spec: connections/hub-inlet-and-slug-catcher.md#equipment-and-sizing-basis
export const heaterAt = (heater: Heater, trip: HeaterTrip, t_s: number): Heater => {
  if (trip.heaterTag !== heater.heaterTag) unsupported('code-heater-trip', `the trip of ${trip.heaterTag} on ${heater.heaterTag}`)
  return trip.trippedAt_s !== undefined && t_s >= trip.trippedAt_s ? { heaterTag: heater.heaterTag, duty_W: 0 } : heater
}
