// The condensate heater HX-6 (PRC, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2). REL: an algebraic duty
// element, not an F2 node. The stream from the slug catcher's condensate valve takes the duty, then a PH flash at MP
// pressure (properties/uv.ts solvePH) gives its outlet state into 20VA002. A trip (RC-53) sets the duty to 0. The
// heater outlet temperature loop is cut (REL), so the duty is the block's.
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { FlashSettings, FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'

export interface Heater { readonly heaterTag: string; readonly duty_W: number }

/** The heated stream into 20VA002 and its PH state at the MP pressure; the duty is 0 when tripped. */
export interface HeaterOutlet { readonly flow: InventoryFlow; readonly state: FlashState; readonly duty_W: number }

// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOf = (heaterTag: string, fieldLifePoint: string): Heater =>
  unsupported('case-RC-47 (heater)', `heaterOf(${heaterTag}, ${fieldLifePoint})`)

// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const heaterOutlet = (heater: Heater, tripped: boolean, inlet: InventoryFlow, mpPressure_Pa: number, face: PropertyFace, settings: FlashSettings): HeaterOutlet =>
  unsupported('case-RC-47 (heater)', `heaterOutlet(${heater.heaterTag}, ${tripped}, ${inlet.enthalpy_W}, ${mpPressure_Pa}, ${face.volumeId}, ${settings.maxIterations})`)
