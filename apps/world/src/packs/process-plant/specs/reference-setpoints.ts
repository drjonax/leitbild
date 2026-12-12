// The reference PWR's trip, relief and actuation setpoints and permissives, stated once each with a class (component
// library programme, step 8).
//
// A setpoint is a choice, so its class is "decided": the evidence says what it was chosen to match. Each one names
// every place the Plant reads it, as the read record addresses a number: a component parameter (filled into the graph
// template from here; the template's JSON does not state it as well) or a threshold of an automation entry (a rule, a
// safety function), which reads the value from here. The read record gives those rows this class and evidence while
// the value in force is the stated one, and the Plant's composite states them as properties. Requirements order them:
// the read record gives each order a verdict on the values in force, whatever operating point or override set them.
//
// Left out, each with its reason: the low-Tavg feedwater isolation, 295.6 °C, since the shared package states no unit
// with an offset and the rule reads °C; the alarms (high pressures, high and low levels, high power), which act on
// nothing; the control setpoints of normal control (spray, heaters, steam dumps, level programs), which an operating
// point sets; and the valve-position indications ("open" above 0.05), which read a position, not a process limit.
//
// The two relief pressures are two properties, not one: the pressurizer's own relief opening, 16.2 MPa, a parameter of
// its relief path the solver reads, and the PORV control rule's opening, 16.18 MPa, with its reseat at 15.85 MPa. The
// control rule opens the PORV just before the relief path would open by itself.

/** 'component', or the automation section that holds the entry (rules, safetyFunctions, ...). */
export type StatedOwner = string

/**
 * Where a Plant reads a stated value, as its read record addresses it: `*` in an id stands for any run of characters,
 * in a key for any one step of the dotted path (a wildcard key names only the numbers it reaches).
 */
export interface StatedAddress {
  readonly owner: StatedOwner
  readonly id: string
  readonly key: string
}

export interface StatedValue {
  readonly label: string
  readonly value: number
  /** A unit of the shared component package's table, or one the plant library adds (library/library.toml). */
  readonly unit: 'MPa' | '%' | 'kg/s' | 'Hz' | 'A'
  readonly class: 'decided'
  readonly evidence: string
  readonly at: ReadonlyArray<StatedAddress>
}

export interface StatedValues {
  readonly values: Readonly<Record<string, StatedValue>>
  /** Each list strictly increasing: every value in force at one entry stands below every value in force at the next. The
   *  read record gives each neighbouring pair a verdict; a Plant that breaks one still compiles and runs. */
  readonly ordered: ReadonlyArray<ReadonlyArray<string>>
}

const pressurizerLadder = "the reference four-loop plant's pressurizer pressure ladder, written absolute, at the gauge pressures Westinghouse plants use"
const containmentLadder = 'the containment pressure ladder, written absolute, at the gauge set points of the standard technical specifications (NUREG-1431 Table 3.3.2-1, bracketed allowable values)'
const frequencyBands = 'NC RfG Article 13 (Commission Regulation (EU) 2016/631, Table 2), Nordic values for a 50 Hz grid, the reference plant\'s nominal frequency'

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
      label: 'Steam generator low-low narrow-range level (reactor trip, auxiliary feedwater start)', value: 20, unit: '%', class: 'decided',
      evidence: 'Narrow-range level, one channel per generator in this model where a real plant votes two of three or four; it trips the reactor and starts auxiliary feedwater.',
      at: [
        { owner: 'rules', id: 'sg-*-level-low-low-reactor-trip', key: 'condition.value' },
        { owner: 'rules', id: 'sg-*-level-low-low-afw-actuation', key: 'condition.value' },
        { owner: 'rules', id: 'sg-level-low-low-turbine-afw-start', key: 'condition.conditions.*.value' },
        { owner: 'rules', id: 'motor-driven-afw-pump-*-dead-bus-hold', key: 'condition.conditions.1.conditions.*.value' },
      ],
    },
    'steam-generator-high-high-level': {
      label: 'P-14, steam generator high-high narrow-range level (feedwater isolation, turbine trip)', value: 82, unit: '%', class: 'decided',
      evidence: 'Above the 55 % level program, before water reaches the steam lines; 82.4 % in NUREG-1431\'s generic Table 3.3.2-1. It isolates main feedwater and trips the turbine, and feedwater is released below it.',
      at: [
        { owner: 'rules', id: 'sg-*-level-high-high-feedwater-isolation', key: 'condition.value' },
        { owner: 'rules', id: 'feedwater-isolation-release', key: 'condition.conditions.*.value' },
        { owner: 'safetyFunctions', id: 'heat-sink', key: 'tree.yes.yes.condition.conditions.*.value' },
        { owner: 'safetyFunctions', id: 'heat-sink', key: 'tree.no.yes.yes.condition.conditions.*.value' },
      ],
    },
    'main-steam-safety-valves-opening': {
      label: 'Main steam safety valves set pressure', value: 8.27, unit: 'MPa', class: 'decided',
      evidence: "The lowest safety valve set pressure of each steam line, the 1,185 psig design pressure; the model stands one valve for the line's five, lifting in proportion up to 8.62 MPa, above the high-pressure alarm and the atmospheric relief valves.",
      at: [
        { owner: 'component', id: 'mainSteamSafetyValve*', key: 'setpointMPa' },
        { owner: 'safetyFunctions', id: 'heat-sink', key: 'tree.yes.condition.conditions.*.value' },
        { owner: 'safetyFunctions', id: 'heat-sink', key: 'tree.no.yes.condition.conditions.*.value' },
      ],
    },
    'steam-generator-relief-valve-opening': {
      label: 'Steam generator atmospheric relief valve opening pressure', value: 7.86, unit: 'MPa', class: 'decided',
      evidence: '1,125 psig, the reference main steam system\'s pressure ladder: above the steam dumps\' no-load 7.6 MPa and below the lowest safety valve; the valve\'s controller opens it above this pressure when the condenser cannot take the steam.',
      at: [{ owner: 'component', id: 'steamGeneratorReliefValve*', key: 'controller.setpoint' }],
    },
    'pressurizer-low-level-cutoff': {
      label: 'Pressurizer low level: heaters off, letdown isolated', value: 17, unit: '%', class: 'decided',
      evidence: 'The level below which every heater is cut off, so that none runs uncovered, and letdown isolates (ERG F-0.6 reads the same level).',
      at: [
        { owner: 'component', id: 'pressurizer', key: 'heaterCutoffLevelPercent' },
        { owner: 'rules', id: 'pzr-level-low-letdown-isolation', key: 'condition.value' },
        { owner: 'rules', id: 'pzr-level-low-heaters-off', key: 'condition.value' },
        { owner: 'rules', id: 'pzr-level-low-heaters-off', key: 'clearCondition.value' },
        { owner: 'safetyFunctions', id: 'rcs-inventory', key: 'tree.yes.condition.value' },
      ],
    },
    'p-6': {
      label: 'P-6, intermediate range permissive', value: 1e-10, unit: 'A', class: 'decided',
      evidence: 'The intermediate range current, 1E-10 A as at Westinghouse plants, above which the source range may be blocked; in this model the source range detectors are energized only below P-6 and P-10.',
      at: [{ owner: 'component', id: 'core', key: 'p6IntermediateRangeCurrentAmps' }],
    },
    'p-10': {
      label: 'P-10, power range permissive', value: 10, unit: '%', class: 'decided',
      evidence: 'Power range, 10 % of rated power as P-7: above it the nuclear instrumentation reads the core at power; in this model the source range detectors are energized only below P-6 and P-10.',
      at: [{ owner: 'component', id: 'core', key: 'p10PowerRangePercent' }],
    },
    'p-7': {
      label: 'P-7, low power reactor trips block permissive', value: 10, unit: '%', class: 'decided',
      evidence: 'Power range: between P-7 and P-8 the loss of two loops\' forced flow trips the reactor (NUREG-1431 Table 3.3.1-1, functions 10, 11 and 16).',
      at: [{ owner: 'rules', id: 'reactor-rcp-breaker-open-trip', key: 'condition.conditions.1.conditions.0.value' }],
    },
    'p-8': {
      label: 'P-8, power range above which one loop\'s loss of flow trips the reactor', value: 48, unit: '%', class: 'decided',
      evidence: 'Power range: above P-8 the loss of one loop\'s forced flow trips the reactor (NUREG-1431 Table 3.3.1-1, functions 10, 11 and 16).',
      at: [{ owner: 'rules', id: 'reactor-rcp-breaker-open-trip', key: 'condition.conditions.0.conditions.0.value' }],
    },
    'p-9': {
      label: 'P-9, power range above which a turbine trip trips the reactor', value: 50, unit: '%', class: 'decided',
      evidence: 'Half of rated power: above it the steam dumps cannot take the whole load a turbine trip rejects; below it the reactor rides the trip out.',
      at: [{ owner: 'rules', id: 'reactor-turbine-trip', key: 'condition.conditions.1.value' }],
    },
    'low-rcp-flow-reactor-trip': {
      label: 'Reactor coolant pump low loop flow reactor trip', value: 3000, unit: 'kg/s', class: 'decided',
      evidence: "This model's choice: about two thirds of a running pump's loop flow (some 4,580 kg/s at the four-loop operating point), below which the trip counts the pump lost; no file names a source for it.",
      at: [{ owner: 'rules', id: 'reactor-low-rcp-flow-trip', key: 'condition.conditions.*.value' }],
    },
    'rcs-inventory-loss-reactor-trip': {
      label: 'RCS inventory loss reactor trip (simulator trip)', value: -250, unit: 'kg/s', class: 'decided',
      evidence: "A net loss of the model's own RCS inventory faster than 250 kg/s, a value no plant instrument measures: a simulator trip, not a plant setpoint; no file names a source for it.",
      at: [{ owner: 'rules', id: 'reactor-low-primary-flow-trip', key: 'condition.value' }],
    },
    'containment-pressure-hi-1': {
      label: 'Containment pressure Hi-1, safety injection', value: 0.128, unit: 'MPa', class: 'decided',
      evidence: `3.86 psig (${containmentLadder}, function 1.c).`,
      at: [{ owner: 'rules', id: 'safety-injection-containment-pressure-high-1', key: 'condition.value' }],
    },
    'containment-pressure-hi-2': {
      label: 'Containment pressure Hi-2, main steam line isolation', value: 0.147, unit: 'MPa', class: 'decided',
      evidence: `6.61 psig (${containmentLadder}).`,
      at: [{ owner: 'rules', id: 'containment-pressure-high-2-steam-line-isolation', key: 'condition.value' }],
    },
    'containment-pressure-hi-3': {
      label: 'Containment pressure Hi-3, containment spray', value: 0.186, unit: 'MPa', class: 'decided',
      evidence: `12.31 psig (${containmentLadder}); ERG F-0.5 reads the same pressure.`,
      at: [
        { owner: 'rules', id: 'containment-pressure-high-3-spray', key: 'condition.value' },
        { owner: 'safetyFunctions', id: 'containment', key: 'tree.yes.condition.value' },
      ],
    },
    'grid-underfrequency-turbine-trip': {
      label: 'Turbine trip on grid frequency below the ride-through band', value: 47.5, unit: 'Hz', class: 'decided',
      evidence: `Below it the code asks nothing of the unit; the relay trips the turbine after 0.5 s (${frequencyBands}).`,
      at: [{ owner: 'rules', id: 'turbine-trip-on-grid-underfrequency', key: 'condition.conditions.1.value' }],
    },
    'grid-sustained-low-frequency-turbine-trip': {
      label: 'Turbine trip on 30 min of grid frequency below the unlimited band', value: 49, unit: 'Hz', class: 'decided',
      evidence: `Between 47.5 and 49.0 Hz the unit stays connected for at least 30 min (${frequencyBands}).`,
      at: [{ owner: 'rules', id: 'turbine-trip-on-sustained-low-grid-frequency', key: 'condition.conditions.1.value' }],
    },
    'grid-sustained-high-frequency-turbine-trip': {
      label: 'Turbine trip on 30 min of grid frequency above the unlimited band', value: 51, unit: 'Hz', class: 'decided',
      evidence: `Between 51.0 and 51.5 Hz the unit stays connected for at least 30 min (${frequencyBands}).`,
      at: [{ owner: 'rules', id: 'turbine-trip-on-sustained-high-grid-frequency', key: 'condition.conditions.1.value' }],
    },
    'grid-overfrequency-turbine-trip': {
      label: 'Turbine trip on grid frequency above the ride-through band', value: 51.5, unit: 'Hz', class: 'decided',
      evidence: `Above it the code asks nothing of the unit; the relay trips the turbine after 0.5 s (${frequencyBands}).`,
      at: [{ owner: 'rules', id: 'turbine-trip-on-grid-overfrequency', key: 'condition.conditions.1.value' }],
    },
  },
  ordered: [
    ['safety-injection-low-pressure', 'p-11', 'low-pressure-reactor-trip', 'porv-reseat', 'porv-open', 'pressurizer-relief-opening', 'high-pressure-reactor-trip', 'pressurizer-safety-valves-opening'],
    ['steam-generator-relief-valve-opening', 'main-steam-safety-valves-opening'],
    ['steam-generator-low-low-level-reactor-trip', 'steam-generator-high-high-level'],
    ['p-7', 'p-8', 'p-9'],
    ['containment-pressure-hi-1', 'containment-pressure-hi-2', 'containment-pressure-hi-3'],
    ['grid-underfrequency-turbine-trip', 'grid-sustained-low-frequency-turbine-trip', 'grid-sustained-high-frequency-turbine-trip', 'grid-overfrequency-turbine-trip'],
  ],
} as const satisfies StatedValues

export type ReferenceSetpoint = keyof typeof referenceSetpoints.values

/** A stated setpoint's value, for the code that reads it. */
export const setpoint = (name: ReferenceSetpoint): number => referenceSetpoints.values[name].value

/** Whether an address's key pattern (`*` for any one step) names this dotted key. */
export const statedKeyMatches = (pattern: string, key: string): boolean => {
  const steps = pattern.split('.'), have = key.split('.')
  return steps.length === have.length && steps.every((step, index) => step === '*' || step === have[index])
}

/** Whether an address's id pattern (with `*`) names this id. */
export const statedIdMatches = (pattern: string, id: string): boolean =>
  new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'u').test(id)
