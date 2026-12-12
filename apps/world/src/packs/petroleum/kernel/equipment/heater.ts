// The condensate heater HX-6 (PRC, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2, plan-RC-47 as narrowed by
// REL). An algebraic duty element, not an F2 node: the duty is the point's `op01-field-hot-reference#fieldEquipment`
// duty_W (the TIC is cut), and the stream from 20LV5001 enters 20VA002 as component flows with h_in + duty (OE-01,
// OE-02: its phase state upstream does not enter the balance). No PH flash (parked). A trip (RC-53) sets the duty to 0.
import type { InventoryFlow } from '../inventory/f2-types.ts'
import { unsupported } from '../unsupported.ts'

export interface Heater { readonly heaterTag: string; readonly duty_W: number }

/** The heated stream into 20VA002: the inlet's component flows, enthalpy flow plus the duty (0 when tripped). */
export interface HeaterOutlet { readonly flow: InventoryFlow; readonly duty_W: number }

/** The heater at `pointId`: `op01-field-hot-reference#fieldEquipment[tag=<heaterTag>,pointId=<pointId>].duty_W`. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOf = (heaterTag: string, pointId: string): Heater =>
  unsupported('case-RC-47 (heater)', `heaterOf(${heaterTag}, ${pointId})`)

// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOutlet = (heater: Heater, tripped: boolean, inlet: InventoryFlow): HeaterOutlet =>
  unsupported('case-RC-47 (heater)', `heaterOutlet(${heater.heaterTag}, ${tripped}, ${inlet.enthalpy_W})`)
