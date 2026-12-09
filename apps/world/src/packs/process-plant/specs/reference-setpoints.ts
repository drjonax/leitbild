// The reference PWR's trip and relief setpoints, stated once each with a class (component library programme, step 8).
//
// A setpoint is a choice, so its class is "decided": the evidence says what it was chosen to match. Each one names
// where the Plant reads it, as the read record addresses a number: a component parameter (filled into the graph
// template from here; the template's JSON does not state it as well) or an I&C rule's threshold (its rule reads the
// value from here). The read record gives those rows this class and evidence while the value in force is the stated
// one, and the Plant's composite states them as properties. Requirements order them: the Pack refuses a reference
// Plant whose values in force break one, whatever operating point or override set them.
//
// The two relief pressures are two properties, not one: the pressurizer's own relief opening, 16.2 MPa, a parameter of
// its relief path the solver reads, and the PORV control rule's opening, 16.18 MPa, with its reseat at 15.85 MPa. The
// control rule opens the PORV just before the relief path would open by itself.

export type StatedOwner = 'component' | 'rules'

/** Where a Plant reads a stated value, as its read record addresses it; `*` in an id stands for any run of characters. */
export interface StatedAddress {
  readonly owner: StatedOwner
  readonly id: string
  readonly key: string
}

export interface StatedValue {
  readonly label: string
  readonly value: number
  /** A unit of the shared component package's table. */
  readonly unit: 'MPa' | '%'
  readonly class: 'decided'
  readonly evidence: string
  readonly at: ReadonlyArray<StatedAddress>
}

export interface StatedValues {
  readonly values: Readonly<Record<string, StatedValue>>
  /** Each list strictly increasing: every value in force at one entry stands below every value in force at the next. */
  readonly ordered: ReadonlyArray<ReadonlyArray<string>>
}

const pressurizerLadder = "the reference four-loop plant's pressurizer pressure ladder, written absolute, at the gauge pressures Westinghouse plants use"

export const referenceSetpoints = {
  values: {
    'pressurizer-relief-opening': {
      label: 'Pressurizer relief path opening pressure', value: 16.2, unit: 'MPa', class: 'decided',
      evidence: `The pressure at which the pressurizer's relief path opens by itself, at its rated pressure, just above the PORV control rule's opening (${pressurizerLadder}).`,
      at: [{ owner: 'component', id: 'pressurizer', key: 'reliefSetpointMPa' }],
    },
    'porv-open': {
      label: 'PORV opening pressure (control rule)', value: 16.18, unit: 'MPa', class: 'decided',
      evidence: `2,335 psig (${pressurizerLadder}).`,
      at: [{ owner: 'rules', id: 'pzr-pressure-high-relief', key: 'condition.value' }],
    },
    'porv-reseat': {
      label: 'PORV reseat pressure (control rule)', value: 15.85, unit: 'MPa', class: 'decided',
      evidence: `Above the spray's 15.65 MPa, so a PORV that opened recloses as pressure falls back (${pressurizerLadder}).`,
      at: [{ owner: 'rules', id: 'pzr-pressure-relief-reset', key: 'condition.value' }],
    },
    'high-pressure-reactor-trip': {
      label: 'High pressurizer pressure reactor trip', value: 16.55, unit: 'MPa', class: 'decided',
      evidence: `2,385 psig, above the PORV's opening, so a PORV that relieves a pressure surge keeps the reactor at power (${pressurizerLadder}).`,
      at: [{ owner: 'rules', id: 'pzr-pressure-high-reactor-trip', key: 'condition.value' }],
    },
    'pressurizer-safety-valves-opening': {
      label: 'Pressurizer code safety valves set pressure', value: 17.24, unit: 'MPa', class: 'decided',
      evidence: `2,485 psig, the valves' own set pressure (${pressurizerLadder}).`,
      at: [{ owner: 'component', id: 'pressurizer', key: 'safetyValveSetpointMPa' }],
    },
    'low-pressure-reactor-trip': {
      label: 'Low pressurizer pressure reactor trip', value: 13.8, unit: 'MPa', class: 'decided',
      evidence: `Below the low-pressure alarm at 14.8 MPa (${pressurizerLadder}).`,
      at: [{ owner: 'rules', id: 'pzr-pressure-low-reactor-trip', key: 'condition.value' }],
    },
    'p-11': {
      label: 'P-11, safety injection block permissive', value: 13.3, unit: 'MPa', class: 'decided',
      evidence: '1,915 psig: below it operators may block safety injection on low pressurizer pressure for a planned cooldown (NUREG-1431 Table 3.3.2-1, function 1.d).',
      at: [{ owner: 'component', id: 'safetyInjectionBlockLogic', key: 'p11PressureMPa' }],
    },
    'safety-injection-low-pressure': {
      label: 'Safety injection on low pressurizer pressure', value: 12.7, unit: 'MPa', class: 'decided',
      evidence: 'About 1,830 psig, within the 1,807 to 1,870 psig Westinghouse plants set it at (NUREG-1431 Table 3.3.2-1, function 1.d).',
      at: [{ owner: 'rules', id: 'safety-injection-low-pzr-pressure', key: 'condition.conditions.0.value' }],
    },
    'high-power-reactor-trip': {
      label: 'High power range reactor trip', value: 110.3, unit: '%', class: 'decided',
      evidence: "3,750 MW of the reference core's 3,400 MW rated power, above the high-power alarm at 105.9 %.",
      at: [{ owner: 'rules', id: 'reactor-high-power-trip', key: 'condition.value' }],
    },
    'steam-generator-low-low-level-reactor-trip': {
      label: 'Steam generator low-low narrow-range level reactor trip', value: 20, unit: '%', class: 'decided',
      evidence: 'Narrow-range level, one channel per generator in this model where a real plant votes two of three or four.',
      at: [{ owner: 'rules', id: 'sg-*-level-low-low-reactor-trip', key: 'condition.value' }],
    },
    'main-steam-safety-valves-opening': {
      label: 'Main steam safety valves set pressure', value: 8.27, unit: 'MPa', class: 'decided',
      evidence: "The lowest safety valve set pressure of each steam line, the 1,185 psig design pressure; the model stands one valve for the line's five, lifting in proportion up to 8.62 MPa, above the high-pressure alarm and the atmospheric relief valves.",
      at: [{ owner: 'component', id: 'mainSteamSafetyValve*', key: 'setpointMPa' }],
    },
  },
  ordered: [
    ['safety-injection-low-pressure', 'p-11', 'low-pressure-reactor-trip', 'porv-reseat', 'porv-open', 'pressurizer-relief-opening', 'high-pressure-reactor-trip', 'pressurizer-safety-valves-opening'],
  ],
} as const satisfies StatedValues

export type ReferenceSetpoint = keyof typeof referenceSetpoints.values

/** A stated setpoint's value, for the code that reads it. */
export const setpoint = (name: ReferenceSetpoint): number => referenceSetpoints.values[name].value

/** Whether an address's id pattern (with `*`) names this id. */
export const statedIdMatches = (pattern: string, id: string): boolean =>
  new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'u').test(id)
