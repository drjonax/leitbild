// The S2 refusal register as labels only: one row per code and scope, its `limitStated` flag and the test ids of
// `receipt:assembly-rules-refusals-s2` (results.json `register`), so a gate runner can count, per row, whether the pack's
// tests of that id passed. No block holds the register (it is a table on the page), so this list is typed once here; it
// carries codes and test ids, no engineering value. The pack's own test file names its tests by these ids.

export interface RegisterRow {
  readonly code: string
  readonly rule: string
  readonly scope?: string
  /** `true` stated, `false` no numeric limit (refuses nothing, never passed), `'warning'` the compile-warning row. */
  readonly limitStated: boolean | 'warning'
  readonly inside: ReadonlyArray<string>
  readonly outside: ReadonlyArray<string>
  /** For a row with no limit: the stage that brings it (assembly rules, Not in S2). */
  readonly neededBy?: string
}

const ar03In = ['AR-03-in-operating-points', ...['producers_count', 'injectors_count', 'ownInjectors_count', 'tieBackSlots_count', 'compressionTrains_count']
  .flatMap(name => [`AR-03-in-${name}-at-min`, `AR-03-in-${name}-at-max`]), 'AR-03-in-ownProducers_count-at-max']
const ar03Out = ['producers_count', 'injectors_count', 'ownProducers_count', 'ownInjectors_count', 'tieBackSlots_count', 'compressionTrains_count']
  .flatMap(name => [`AR-03-out-${name}-below-min`, `AR-03-out-${name}-above-max`])
const ar11In = ['AR-11-in', 'AR-11-in-V4-at-bound', 'AR-11-in-V5-stream-max', 'AR-11-in-V5-hub-point-early-producers-6', 'AR-11-in-V5-route-max',
  'AR-11-in-V5-corner-producers-min-route-min', 'AR-11-in-V5-corner-producers-max-route-min']
const row = (code: string, rule: string, inside: ReadonlyArray<string>, outside: ReadonlyArray<string>, extra: Partial<RegisterRow> = {}): RegisterRow =>
  ({ code, rule, limitStated: true, inside, outside, ...extra })
const out = (rule: string, code: string, ...more: string[]) => [`${rule}-out-${code}`, ...more.map(suffix => `${rule}-out-${code}-${suffix}`)]

/** The register's rows (32: 27 stated, 4 without a numeric limit, 1 warning), grouped by rule. */
// spec: field/assembly-rules.md#s2-refusal-register
export const s2Register: ReadonlyArray<RegisterRow> = [
  ...['outlet_unconnected', 'daisy_chain', 'slot_shared', 'split_hub'].map(code => row(`topology_${code}`, 'AR-01', ['AR-01-in'], out('AR-01', `topology_${code}`))),
  row('port_unknown', 'AR-02', ['AR-02-in'], out('AR-02', 'port_unknown', 'wi-in-no-injectors')),
  row('port_kind_mismatch', 'AR-02', ['AR-02-in'], out('AR-02', 'port_kind_mismatch', 'cable-swap')),
  ...['port_direction', 'port_no_connection_item', 'connection_kind_undefined'].map(code => row(code, 'AR-02', ['AR-02-in'], out('AR-02', code))),
  row('operating_point_unknown', 'AR-03', ar03In, out('AR-03', 'operating_point_unknown')),
  row('parameter_out_of_range', 'AR-03', ar03In, [...ar03Out, 'AR-03-out-FL-S1-no-producer'], { scope: 'six counted ranges' }),
  row('inlet_slots_exceeded', 'AR-04', ['AR-04-in'], out('AR-04', 'inlet_slots_exceeded')),
  row('capacity_exceeded', 'AR-05', ['AR-05-in-producers-min', 'AR-05-in-producers-rf1', 'AR-05-in-producers-max', 'AR-05-in-hp-liquid-at-limit', 'AR-05-in-mp-liquid-at-limit'],
    ['AR-05-out-oil-gas-silvia-plateau', 'AR-05-out-hp-liquid', 'AR-05-out-mp-liquid'], { scope: 'oil, gas, HP liquid, MP liquid' }),
  row('meg_supply_missing', 'AR-06', ['AR-06-in'], out('AR-06', 'meg_supply_missing')),
  row('meg_capacity_exceeded', 'AR-06', [], [], { limitStated: false, neededBy: 'S3' }),
  row('overpressure_unprotected', 'AR-07', ['AR-07-in'], out('AR-07', 'overpressure_unprotected', 'value')),
  row('overpressure_rating_insufficient', 'AR-07', ['AR-07-in'], ['AR-07-out-rating-line', 'AR-07-out-rating-reception', 'AR-07-out-rating-hipps-no-length'], { scope: 'multiphase line and hub inlet' }),
  row('overpressure_rating_insufficient', 'AR-07', [], [], { scope: 'injection and chemical lines', limitStated: false, neededBy: 'S3' }),
  row('gas_release_exceeded', 'AR-08', [], [], { limitStated: false, neededBy: 'S5' }),
  row('power_export_exceeded', 'AR-09', [], [], { limitStated: false, neededBy: 'S5' }),
  row('no_control_path', 'AR-10', ['AR-10-in'], out('AR-10', 'no_control_path')),
  ...['fluid_missing', 'fluid_not_in_catalogue', 'property_receipt_missing', 'property_receipt_stale'].map(code => row(code, 'AR-11', ar11In, out('AR-11', code))),
  row('fluid_not_covered', 'AR-11', ar11In, out('AR-11', 'fluid_not_covered', 'W-CG-A')),
  row('inflow_outside_composition_domain', 'AR-11', ar11In, ['AR-11-out-V4-family', 'AR-11-out-V4-numeric']),
  row('connection_parameter_unverified', 'AR-11', ar11In, ['parameter', 'no-range', 'declared-with-value', 'riser', 'route-beyond', 'route-register-max', 'route-below-RC-50'].map(suffix => `AR-11-out-V5-${suffix}`)),
  row('connection_stream_unverified', 'AR-11', ar11In, ['stream', 'hub-point-plateau-producers-min', 'hub-point-early-producers-max', 'hub-point-early-producers-7', 'corner-producers-max-route-max']
    .map(suffix => `AR-11-out-V5-${suffix}`), { scope: 'stream range and joint region' }),
  row('connection_restart_unverified', 'AR-11', ['AR-11-in-V5-warning-producers-3-rf1-route'], ['AR-11-contrast-V5-warning-RC-48', 'AR-11-contrast-V5-warning-rf1'], { limitStated: 'warning' }),
  row('tag_prefix_collision', 'AR-12', ['AR-12-in'], out('AR-12', 'tag_prefix_collision')),
  row('connection_shorter_than_distance', 'AR-13', ['AR-13-in-min', 'AR-13-in-max'], ['AR-13-out-min', 'AR-13-out-max']),
]
