// A CA-driven liquid control valve at F1-RC03 (PRC; interface by SE at plan-RC-03, body in code-valves). Travel: a
// positioner lag (state hStar) followed by a stroke-rate limit (state h), clamped at the ends (E-2 is a clamp, no ledger).
// Flow: linear characteristic on a held drop, Q = Q_ref·f(h)/f(h_ref) at the run's point (W-17: the full IEC law
// needs p_c). Other characteristics are refused. A valve closed at the point has no capacity: demanding flow raises.

/** A valve as the travel and held-drop laws read it, from the vessel block's `valves[]` and the hot reference. */
export interface HeldDropValve {
  readonly tag: string
  readonly characteristic: 'linear'
  readonly positionerTimeConstant_s: number
  readonly strokeTimeOpen_s: number
  readonly strokeTimeClose_s: number
  /** The hot-reference outlet stream's volume flow, m3/s, and `valveOpening_fraction`, at the run's point. */
  readonly referenceFlow_m3_per_s: number
  readonly referenceOpening_fraction: number
}

/** A valve's slice of the y vector, in this order (owner: the valve). */
export interface ValveTravel {
  readonly hStar: number
  readonly h: number
}

/** The valve `tag` of `volumeId`'s vessel block at `fieldLifePoint`; refuses a characteristic other than linear. */
// spec: model/valves-and-actuators.md#control-valves
// spec: model/valves-and-actuators.md#inherent-characteristics
export const heldDropValve = (volumeId: string, tag: string, fieldLifePoint: string): HeldDropValve => {
  throw new Error('unsupported: heldDropValve is built in code-valves')
}

/** d(hStar)/dt and dh/dt for the controller's demand (fraction); travel clamped to [0, 1]. */
// spec: model/valves-and-actuators.md#valve-opening
// spec: model/valves-and-actuators.md#validity-and-events
export const valveTravelDerivative = (valve: HeldDropValve, demand_fraction: number, travel: ValveTravel): ValveTravel => {
  throw new Error('unsupported: valveTravelDerivative is built in code-valves')
}

/** Liquid volume flow at travel h on the held drop, m3/s; `unsupported` (W-17) when the reference opening is 0. */
// spec: model/valves-and-actuators.md#liquid-flow
export const heldDropFlow = (valve: HeldDropValve, travel_fraction: number): number => {
  throw new Error('unsupported: heldDropFlow is built in code-valves')
}
