// AR-11 V4 (inflow composition) and V5 (connection parameters, stream, hub point, joint region) on the whole S2 field,
// with the joint-region compile warning. V5 fails closed: a parameter with no verified range refuses the field.
import type { FieldWarning, NotEvaluatedRow } from '../connections.ts'
import type { FluidEntry } from '../inputs.ts'
import type { Refusal } from '../refusals.ts'
import type { FieldRuleInputs, Range } from './inputs.ts'
import { hubs, parameterOf, production, refusal, routeOf, type Field, type FieldConnection } from './topology.ts'

const inside = (value: number, [lo, hi]: Range) => lo <= value && value <= hi
const unverified = (c: FieldConnection, name: string, reason: string) =>
  refusal('connection_parameter_unverified', 'AR-11', c.itemId, ['parameters', name], `connection ${c.itemId} parameter ${name} ${reason}`)
const streamUnverified = (c: FieldConnection, reason: string) =>
  refusal('connection_stream_unverified', 'AR-11', c.itemId, ['from'], `connection ${c.itemId} stream is outside the range its pages were verified for${reason}`)

/** V4: for every family the hub's volumes read, a receipt element with exactly the inflow's fluids, their waters, and
 * the coordinate inside its span; not evaluated on a placed field until the family assignment is read. */
// spec: field/assembly-rules.md#ar-11-validity
export const compositionRefusals = (field: Field, inputs: FieldRuleInputs, fluids: ReadonlyArray<FluidEntry>): { refusals: Refusal[]; notEvaluated: NotEvaluatedRow[] } => {
  const { v4, receipt } = inputs
  if (v4 === undefined || receipt.state === 'absent') {
    return { refusals: [], notEvaluated: [{ code: 'inflow_outside_composition_domain', rule: 'AR-11', scope: 'V4 on a placed field', reason: 'the family assignment of op01-property-method-s2#streamFamilies and the inflow coordinate are not read (assembly rules, unresolved decision 17)' }] }
  }
  const { hubOf } = production(field)
  const refusals = hubs(field).flatMap(hub => {
    const fed = [...new Set(field.platforms.filter(platform => hubOf.get(platform.definition.id) === hub.definition.id).map(platform => platform.fluidId))]
    return Object.entries(v4.familyInflows(hub.fluidId, fed)).filter(([familyId, ids]) => {
      const waters = fluids.filter(entry => ids.includes(entry.id)).flatMap(entry => [entry.waterId, entry.condensedWaterId]).filter(id => id !== undefined)
      return !(receipt.compositionDomain ?? []).some(element => element.familyId === familyId && element.fluids.length === ids.length && ids.every(id => element.fluids.includes(id))
        && waters.every(id => element.waters.includes(id)) && v4.coordinate !== undefined && element.aqueousNaClMolality_mol_per_kg !== undefined && inside(v4.coordinate, element.aqueousNaClMolality_mol_per_kg))
    }).map(([, ids]) => refusal('inflow_outside_composition_domain', 'AR-11', hub.definition.id, ['fluidId'], `fluid ${ids.join('+')} is not covered by property receipt ${receipt.receiptId}`))
  })
  return { refusals, notEvaluated: [] }
}

/** V5 on each matched item: its parameters against `rangeRef`, its stream against `#verifiedStreamRange`, the hub point
 * admitted for mixed inflow, and the joint region of route and rate; a containing box's `warning` is a compile warning. */
// spec: field/assembly-rules.md#ar-11-validity
// spec: field/assembly-rules.md#s2-limits-per-rule
// spec: field/connection-items.md#parameters-per-kind
export const connectionRefusals = (field: Field, matched: ReadonlyArray<FieldConnection>, inputs: FieldRuleInputs): { refusals: Refusal[]; warnings: FieldWarning[] } => {
  const refusals: Refusal[] = []
  const warnings: FieldWarning[] = []
  const { verifiedRanges: ranges, verifiedStreamRange: stream } = inputs
  for (const c of matched) {
    const kind = inputs.kinds.find(spec => spec.connectionKind === c.connectionKind)!
    const route = routeOf(field, c, inputs)
    for (const { name, rangeRef, derived } of kind.parameters) {
      if (rangeRef.startsWith('not range-checked')) continue
      const authored = c.parameters[name]
      if (rangeRef === 'none in S2') {
        if (authored !== undefined) refusals.push(unverified(c, name, 'has no verified range'))
        continue
      }
      const value = name === 'routeLength_m' ? route?.routeLength_m : authored
      if (value === undefined && derived) continue // derived from the placed platforms; not compared (as the reference predicate)
      const range = ranges?.[rangeRef.split('.').slice(1).join('.')]
      if (value === undefined || range === undefined) refusals.push(unverified(c, name, 'has no verified range'))
      else if (typeof value !== 'number') {
        const types = range as Readonly<Record<string, ReadonlyArray<string>>>
        if (value.some(riser => !(types[String(riser.end)] ?? []).includes(String(riser.riserType)))) refusals.push(unverified(c, name, 'is outside the range its pages were verified for'))
      } else if (!inside(value, range as Range)) refusals.push(unverified(c, name, `${value} is outside [${(range as Range).join(', ')}]`))
    }
    if (kind.streamRangeRef === 'none in S2') continue
    const source = field.platforms.find(platform => platform.definition.id === c.from.plantId)
    const n = parameterOf(source, 'producers_count') ?? 0
    const gas = n * inputs.perWell.gas
    if (stream === undefined || !stream.fluidIds.includes(source?.fluidId ?? '') || !inside(gas, stream.gasRate_Sm3_per_s) || !inside(n * inputs.perWell.condensedWater, stream.condensedWaterRate_Sm3_per_s)) {
      refusals.push(streamUnverified(c, ''))
    }
    const hub = field.platforms.find(platform => platform.definition.id === c.to.plantId)
    if (hub?.template === 'silvia' && n >= 1) {
      const point = hub.operatingPoint?.fieldLifePoint ?? 'none'
      const admission = inputs.hubPointAdmission.points[point]
      const span = admission?.producersRange_count
      if (!admission?.admitted || (span !== undefined && !inside(n, span))) {
        refusals.push(streamUnverified(c, `: hub ${hub.definition.id} at ${point} with ${n} producers connected is not an admitted point (${inputs.hubPointAdmission.source}); host-ullage allocation deferred`))
      }
    }
    const boxes = ranges?.jointRegion
    if (boxes === undefined || route === undefined || stream === undefined) continue
    const containing = boxes.filter(box => inside(route.routeLength_m, box.routeLength_m) && inside(gas, box.gasRate_Sm3_per_s))
    if (containing.length === 0) refusals.push(streamUnverified(c, `: route length ${route.routeLength_m} m at ${gas} Sm3/s lies outside every box of the verified joint region`))
    for (const { warning } of containing) if (warning !== undefined) {
      warnings.push({ code: 'connection_restart_unverified', rule: 'AR-11', itemId: c.itemId, field: ['parameters', 'routeLength_m'], reason: `connection ${c.itemId} admitted with a warning: ${warning.reason}` })
    }
  }
  return { refusals, warnings }
}
