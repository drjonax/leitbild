// The condensate heater HX-6 (PRC, case-RC-47; interface by SE, xbuild 2026-12-12-s2, plan-RC-47 as narrowed by REL).
// An algebraic duty element, not an F2 node: the duty is the point's `op01-field-hot-reference#fieldEquipment` duty_W
// (the TIC is cut), and the stream from 20LV5001 enters 20VA002 as component flows with h_in + duty (OE-01, OE-02: its
// phase state upstream does not enter the balance). No PH flash (parked). A trip (RC-53) sets the duty to 0.
import { one } from '../../blocks/reader.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'

export interface Heater { readonly heaterTag: string; readonly duty_W: number }

/** The heated stream into 20VA002: the inlet's component flows, enthalpy flow plus the duty (0 when tripped). */
export interface HeaterOutlet { readonly flow: InventoryFlow; readonly duty_W: number }

/** The heater at `pointId`: `op01-field-hot-reference#fieldEquipment[tag=<heaterTag>,pointId=<pointId>].duty_W`. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOf = (heaterTag: string, pointId: string): Heater => {
  const row = one(op01FieldHotReference.get('fieldEquipment'), e => e.tag === heaterTag && e.pointId === pointId, `op01-field-hot-reference#fieldEquipment[tag=${heaterTag},pointId=${pointId}]`) as { readonly duty_W?: unknown }
  if (typeof row.duty_W !== 'number') throw new Error(`unsupported: op01-field-hot-reference#fieldEquipment[tag=${heaterTag},pointId=${pointId}].duty_W is absent`)
  return { heaterTag, duty_W: row.duty_W }
}

// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOutlet = (heater: Heater, tripped: boolean, inlet: InventoryFlow): HeaterOutlet => {
  const duty_W = tripped ? 0 : heater.duty_W
  return { flow: { component_mol_per_s: inlet.component_mol_per_s, enthalpy_W: inlet.enthalpy_W + duty_W }, duty_W }
}
