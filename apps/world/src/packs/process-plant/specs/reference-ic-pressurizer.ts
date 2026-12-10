import type { ProcessPlantIcRule } from '../runtime/index.ts'
import { alarm, annunciator, comparison, deadbandController, reactorTripBreakerWrites, rule, trip, write } from './reference-ic-helpers.ts'
import { expectedAfterReactorTrip } from './reference-ic-first-out-groups.ts'
import { setpoint } from './reference-setpoints.ts'

const pzrAlarm = annunciator({
  system: 'reactorCoolantSystem',
  equipmentId: 'pressurizer',
  group: 'pressurizer',
  priority: 'high',
  role: 'symptom',
})

// The pressure reactor trips are the reactor protection system's, in the reactor trip's first-out group: expected
// after its first-out unless one of them is it, as every reactor trip but the first out is.
const pzrReactorTrip = annunciator({
  system: 'reactorProtection',
  equipmentId: 'pressurizer',
  group: 'reactor-protection',
  firstOutGroup: 'reactor-trip',
  priority: 'urgent',
  role: 'automaticAction',
  expectedAfter: expectedAfterReactorTrip,
})

// Pressurizer pressure ladder of the reference four-loop plant, absolute, with
// the gauge pressure Westinghouse plants set it at: normal 15.5 MPa
// (2,235 psig), held by the heaters below 15.35 MPa and the spray above
// 15.65 MPa (2,260 psig); the high-pressure alarm at 16.0 MPa (2,306 psig);
// the PORV opening at 16.18 MPa (2,335 psig) and reseating at 15.85 MPa; the
// high-pressure reactor trip above it at 16.55 MPa (2,385 psig), so a PORV
// that relieves a pressure surge keeps the reactor at power; the code safety
// valves at 17.24 MPa (2,485 psig, the valves' own set pressure). Below
// normal: the low-pressure alarm at 14.8 MPa, the low-pressure reactor trip at
// 13.8 MPa, P-11 at 13.3 MPa and safety injection at 12.7 MPa
// (reference-ic-safety-injection.ts). The PORV's opening and reseat and the
// two reactor trips are stated, with their class, in reference-setpoints.ts.
const highPressureAlarmMPa = 16.0
const porvOpenMPa = setpoint('porv-open')
const porvReseatMPa = setpoint('porv-reseat')
const highPressureReactorTripMPa = setpoint('high-pressure-reactor-trip')
const lowPressureAlarmMPa = 14.8
const lowPressureReactorTripMPa = setpoint('low-pressure-reactor-trip')

/** The level control's low deviation alarm, below the level program. */
const levelDeviationAlarmPercent = 5

/**
 * The low-level bistable, at the pressurizer's heater cutoff level
 * (heaterCutoffLevelPercent), on the level it reads, so a display draws it on
 * the level beside the alarm it raises.
 */
const lowLevelCutoffPercent = setpoint('pressurizer-low-level-cutoff')

// What tells an operator the relief path passes steam: the PORV's acoustic
// flow monitor, its tailpipe thermocouple and the relief tank's pressure,
// temperature and level, each annunciated as at a Westinghouse four-loop
// plant. The tailpipe of a tight valve sits at the containment's 35 to
// 50 °C; one that passes steam reads well above 100 °C, so its alarm stands
// at 70 °C (about 160 °F). The relief tank's nitrogen blanket stands at
// 0.12 MPa (3 psig) and alarms at 0.157 MPa (8 psig), long before its
// rupture disk bursts at 0.79 MPa (100 psig); its water, at the
// containment's temperature, alarms at 49 °C (120 °F); its level, 72 %
// normally, alarms at 80 %, the rise some 4 t of condensed steam brings.
const tailpipeTemperatureHighC = 70
const reliefTankPressureHighMPa = 0.157
const reliefTankTemperatureHighC = 49
const reliefTankLevelHighPercent = 80

const reliefTankAlarm = annunciator({ ...pzrAlarm, equipmentId: 'pressurizerReliefTank' })

const reliefPathAlarms = (): ReadonlyArray<ProcessPlantIcRule> => [
  rule({
    id: 'pzr-porv-flow',
    label: 'Pressurizer PORV flow',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PORV-456A-ACOUSTIC' }, '==', true),
    clearCondition: comparison({ tagId: 'PORV-456A-ACOUSTIC' }, '==', false),
    clearDelayMs: 1_000,
    delayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'porv-flow',
      title: 'Pressurizer PORV flow',
      message: 'The PORV\'s acoustic flow monitor reads flow through the valve: the PORV passes reactor coolant steam to the relief tank.',
      severity: 'warning',
      annunciator: pzrAlarm,
    })],
  }),
  rule({
    id: 'pzr-porv-tailpipe-temperature-high',
    label: 'Pressurizer PORV tailpipe temperature high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PORV-456A-TEMP' }, '>', tailpipeTemperatureHighC),
    clearCondition: comparison({ tagId: 'PORV-456A-TEMP' }, '<', tailpipeTemperatureHighC - 5),
    clearDelayMs: 2_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'porv-tailpipe-temperature-high',
      title: 'PORV tailpipe temperature high',
      message: `The PORV's tailpipe reads above ${tailpipeTemperatureHighC} °C: the valve passes, or has just passed, steam.`,
      severity: 'warning',
      annunciator: pzrAlarm,
    })],
  }),
  rule({
    id: 'prt-pressure-high',
    label: 'Pressurizer relief tank pressure high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PRT-PRESS' }, '>', reliefTankPressureHighMPa),
    clearCondition: comparison({ tagId: 'PRT-PRESS' }, '<', reliefTankPressureHighMPa - 0.01),
    clearDelayMs: 2_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'prt-pressure-high',
      title: 'Relief tank pressure high',
      message: `The pressurizer relief tank's pressure is above ${reliefTankPressureHighMPa} MPa: relief or safety valve discharge is heating its water and squeezing its nitrogen blanket.`,
      severity: 'warning',
      annunciator: reliefTankAlarm,
    })],
  }),
  rule({
    id: 'prt-temperature-high',
    label: 'Pressurizer relief tank temperature high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PRT-TEMP' }, '>', reliefTankTemperatureHighC),
    clearCondition: comparison({ tagId: 'PRT-TEMP' }, '<', reliefTankTemperatureHighC - 2),
    clearDelayMs: 2_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'prt-temperature-high',
      title: 'Relief tank temperature high',
      message: `The pressurizer relief tank's water is above ${reliefTankTemperatureHighC} °C: discharge has heated it.`,
      severity: 'warning',
      annunciator: reliefTankAlarm,
    })],
  }),
  rule({
    id: 'prt-level-high',
    label: 'Pressurizer relief tank level high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PRT-LVL' }, '>', reliefTankLevelHighPercent),
    clearCondition: comparison({ tagId: 'PRT-LVL' }, '<', reliefTankLevelHighPercent - 2),
    clearDelayMs: 2_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'prt-level-high',
      title: 'Relief tank level high',
      message: `The pressurizer relief tank's level is above ${reliefTankLevelHighPercent} %: discharge has condensed into it.`,
      severity: 'warning',
      annunciator: reliefTankAlarm,
    })],
  }),
]

export const pressurizerReferenceIcRules = (): ReadonlyArray<ProcessPlantIcRule> => [
  rule({
    id: 'pzr-pressure-low',
    label: 'Pressurizer pressure low',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PT-455' }, '<', lowPressureAlarmMPa),
    clearCondition: comparison({ tagId: 'PT-455' }, '>', 15.0),
    clearDelayMs: 1_000,
    delayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    // After a trip from power the coolant shrinks as it cools to no-load and pressure dips below the alarm for a
    // few minutes: expected then, as the steam generators' shrink is. Before a trip it is a symptom.
    effects: [alarm({
      id: 'pressure-low',
      title: 'Pressurizer pressure low',
      message: 'Pressurizer pressure is below the reference low-pressure threshold.',
      severity: 'warning',
      annunciator: annunciator({ ...pzrAlarm, expectedAfter: expectedAfterReactorTrip }),
    })],
  }),
  rule({
    id: 'pzr-pressure-high',
    label: 'Pressurizer pressure high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PT-455' }, '>', highPressureAlarmMPa),
    clearCondition: comparison({ tagId: 'PT-455' }, '<', 15.9),
    clearDelayMs: 1_000,
    delayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'pressure-high',
      title: 'Pressurizer pressure high',
      message: 'Pressurizer pressure is above the reference high-pressure threshold.',
      severity: 'warning',
      annunciator: pzrAlarm,
    })],
  }),
  rule({
    id: 'pzr-pressure-high-relief',
    label: 'Pressurizer PORV open on high pressure',
    // Pressure control, not protection: the PORV opens from the pressure
    // controller's bistable at its set point, so it is no actuation and
    // annunciates nothing; its discharge shows on the relief flow alarm.
    ruleClass: 'normalControl',
    condition: comparison({ tagId: 'PT-455' }, '>', porvOpenMPa),
    delayMs: 1_000,
    // It acts on every rise past its set point, so the PORV cycles between it
    // and its reseat pressure rather than opening once.
    latch: false,
    resetWhenClear: true,
    effects: [write('open-porv', { tagId: 'PORV-456A' }, 1)],
  }),
  ...reliefPathAlarms(),
  rule({
    id: 'pzr-safety-valve-open',
    label: 'Pressurizer safety valve open',
    ruleClass: 'alarm',
    // On the valves' flow monitors: a code safety valve lifts only past 17.24 MPa and reseats 5 % below it.
    condition: comparison({ tagId: 'PSV-8010-OPEN' }, '==', true),
    clearCondition: comparison({ tagId: 'PSV-8010-OPEN' }, '==', false),
    clearDelayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'safety-valve-open',
      title: 'Pressurizer safety valve open',
      message: 'The pressurizer code safety valves have lifted and are discharging reactor coolant steam to the relief tank.',
      severity: 'critical',
      annunciator: annunciator({ ...pzrAlarm, priority: 'urgent' }),
    })],
  }),
  // The PORV block valve's position is status, not an alarm: operators shut
  // it to isolate a PORV that leaks or sticks open, the right action, and its
  // position feedback (MOV-8000A-POS) shows where it stands.
  rule({
    id: 'pzr-pressure-low-reactor-trip',
    label: 'Pressurizer pressure low reactor trip',
    ruleClass: 'protection',
    modes: ['powerOperation'],
    condition: comparison({ tagId: 'PT-455' }, '<', lowPressureReactorTripMPa),
    delayMs: 1_000,
    effects: [
      trip({
        id: 'low-pzr-pressure-reactor-trip',
        title: 'Low pressurizer pressure reactor trip',
        message: 'Pressurizer pressure is below the reference reactor-trip threshold.',
        annunciator: pzrReactorTrip,
      }),
      ...reactorTripBreakerWrites('low-pzr-pressure-trip'),
      write('insert-control-rods-low-pzr-pressure', { path: 'core.rodInsertionFraction' }, 1),
    ],
  }),
  rule({
    id: 'pzr-pressure-high-reactor-trip',
    label: 'Pressurizer pressure high reactor trip',
    ruleClass: 'protection',
    modes: ['powerOperation'],
    condition: comparison({ tagId: 'PT-455' }, '>', highPressureReactorTripMPa),
    delayMs: 1_000,
    effects: [
      trip({
        id: 'high-pzr-pressure-reactor-trip',
        title: 'High pressurizer pressure reactor trip',
        message: `Pressurizer pressure is above the ${highPressureReactorTripMPa} MPa (2,385 psig) high-pressure reactor trip set point, above the PORV's opening.`,
        annunciator: pzrReactorTrip,
      }),
      ...reactorTripBreakerWrites('high-pzr-pressure-trip'),
      write('insert-control-rods-high-pzr-pressure', { path: 'core.rodInsertionFraction' }, 1),
    ],
  }),
  rule({
    id: 'pzr-pressure-relief-reset',
    label: 'Pressurizer relief reset',
    ruleClass: 'normalControl',
    condition: comparison({ tagId: 'PT-455' }, '<', porvReseatMPa),
    latch: false,
    resetWhenClear: true,
    effects: [write('close-porv', { tagId: 'PORV-456A' }, 0)],
  }),
  ...deadbandController({
    id: 'pzr-pressure',
    label: 'Pressurizer pressure',
    signal: { tagId: 'PT-455' },
    low: {
      threshold: 15.35,
      // A Westinghouse four-loop pressurizer has about 1.8 MW of heaters: a
      // proportional group of about 0.4 MW, full on 0.1 MPa below normal
      // pressure, and backup groups of about 1.4 MW on below that. Here
      // both are full on below the band and off within it: the model's
      // pressurizer loses no heat to its surroundings or to spray bypass, so
      // it holds its pressure with no heater on and needs no group modulating
      // across the band to make up a standing loss.
      effects: [
        write('energize-heaters', { tagId: 'PZR-HTR' }, 0.4),
        write('energize-backup-heaters', { tagId: 'PZR-HTR-BU' }, true),
        write('stop-spray', { tagId: 'PZR-SPRAY' }, 0),
      ],
    },
    high: {
      threshold: 15.65,
      effects: [
        write('deenergize-heaters', { tagId: 'PZR-HTR' }, 0),
        write('deenergize-backup-heaters', { tagId: 'PZR-HTR-BU' }, false),
        write('start-spray', { tagId: 'PZR-SPRAY' }, 120),
      ],
    },
    normal: {
      min: 15.4,
      max: 15.6,
      effects: [
        write('deenergize-heaters-normal', { tagId: 'PZR-HTR' }, 0),
        write('deenergize-backup-heaters-normal', { tagId: 'PZR-HTR-BU' }, false),
        write('stop-spray-normal', { tagId: 'PZR-SPRAY' }, 0),
      ],
    },
  }),
  // The low-level alarm is the level control's low deviation: level more than
  // 5 % below its program, as Westinghouse plants set it. A fixed limit would
  // stand after every trip, where the program itself falls to its 25 %
  // no-load level.
  rule({
    id: 'pzr-level-deviation-low',
    label: 'Pressurizer level low deviation from program',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PZR-LVL-DEV' }, '<', -levelDeviationAlarmPercent),
    clearCondition: comparison({ tagId: 'PZR-LVL-DEV' }, '>', -levelDeviationAlarmPercent + 1),
    clearDelayMs: 1_000,
    delayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'level-deviation-low',
      title: 'Pressurizer level low deviation',
      message: `Pressurizer level is more than ${levelDeviationAlarmPercent} % below its program, the level the loops' average temperature sets.`,
      severity: 'warning',
      annunciator: pzrAlarm,
    })],
  }),
  // The low-level bistable at 17 % cuts off every heater, so that none runs
  // uncovered (the pressurizer's own breakers open below its cutoff level),
  // and isolates letdown, so that the system keeps its water. Letdown stays
  // isolated until an operator opens it again.
  rule({
    id: 'pzr-level-low-letdown-isolation',
    label: 'Pressurizer level low letdown isolation',
    ruleClass: 'normalControl',
    condition: comparison({ tagId: 'PZR-LVL' }, '<', lowLevelCutoffPercent),
    latch: false,
    resetWhenClear: true,
    effects: [write('isolate-letdown', { tagId: 'LET-ISOL' }, 0)],
  }),
  rule({
    id: 'pzr-level-low-heaters-off',
    label: 'Pressurizer level low, heaters off',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PZR-LVL' }, '<', lowLevelCutoffPercent),
    clearCondition: comparison({ tagId: 'PZR-LVL' }, '>=', lowLevelCutoffPercent),
    clearDelayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'heaters-off-letdown-isolated',
      title: 'Pressurizer level low: heaters off, letdown isolated',
      message: `Pressurizer level is below the ${lowLevelCutoffPercent} % cutoff: every heater is off and letdown is isolated.`,
      severity: 'critical',
      annunciator: annunciator({ ...pzrAlarm, priority: 'urgent' }),
    })],
  }),
  rule({
    id: 'pzr-level-high',
    label: 'Pressurizer level high',
    ruleClass: 'alarm',
    condition: comparison({ tagId: 'PZR-LVL' }, '>', 75),
    clearCondition: comparison({ tagId: 'PZR-LVL' }, '<', 70),
    clearDelayMs: 1_000,
    delayMs: 1_000,
    latch: false,
    resetWhenClear: true,
    effects: [alarm({
      id: 'level-high',
      title: 'Pressurizer level high',
      message: 'Pressurizer level is above the reference high-level threshold.',
      severity: 'warning',
      annunciator: pzrAlarm,
    })],
  }),
]
