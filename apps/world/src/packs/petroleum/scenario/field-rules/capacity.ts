// AR-04 inlet slots, AR-05 processing capacity, AR-06 lean-MEG supply and AR-07 overpressure on the whole S2 field.
// A leg whose value no block holds at this point is recorded as not evaluated, never passed and never defaulted.
import type { NotEvaluatedRow } from '../connections.ts'
import type { Refusal } from '../refusals.ts'
import type { FieldRuleInputs } from './inputs.ts'
import { hubs, parameterOf, production, refusal, wellheads, type Field, type FieldConnection } from './topology.ts'

const fedBy = (field: Field, hubId: string) => {
  const { hubOf } = production(field)
  return wellheads(field).filter(well => hubOf.get(well.definition.id) === hubId)
}

/** AR-04: connected wellhead platforms ≤ the hub instance's `tieBackSlots_count`. */
// spec: field/assembly-rules.md#ar-04-inlet-slots
export const inletSlotRefusals = (field: Field): Refusal[] => hubs(field).flatMap(hub => {
  const id = hub.definition.id
  const fed = fedBy(field, id).length
  const slots = parameterOf(hub, 'tieBackSlots_count') ?? 0
  return fed > slots ? [refusal('inlet_slots_exceeded', 'AR-04', id, ['parameters', 'tieBackSlots_count'], `hub ${id} receives ${fed} wellhead platforms; it has ${slots} inlet slots`)] : []
})

/** AR-05: the summed inflow per phase against the one class, bounds included; liquid legs only where a block holds them. */
// spec: field/assembly-rules.md#ar-05-processing-capacity
// spec: field/assembly-rules.md#s2-limits-per-rule
export const capacityRefusals = (field: Field, inputs: FieldRuleInputs): { refusals: Refusal[]; notEvaluated: NotEvaluatedRow[] } => {
  const refusals: Refusal[] = []
  const notEvaluated: NotEvaluatedRow[] = []
  const { capacity, perWell } = inputs
  for (const hub of hubs(field)) {
    const id = hub.definition.id
    const point = hub.operatingPoint?.fieldLifePoint
    if (point === undefined) continue // AR-03 refuses a Silvia instance without an operating point at item expansion
    const producers = fedBy(field, id).map(well => parameterOf(well, 'producers_count') ?? 0)
    const own = inputs.silviaRates(point)
    const sum = (perProducer: number) => producers.reduce((total, n) => total + n * perProducer, 0)
    const liquid = inputs.stageLiquid(point, producers)
    const legs = [
      ['oil', own.oil + sum(perWell.condensate), capacity.oilCapacity_Sm3_per_s],
      ['gas', own.gas + sum(perWell.gas), capacity.gasCapacity_Sm3_per_s],
      ['hp-liquid', liquid['hp-liquid'], capacity.liquidCapacity_m3_per_s],
      ['mp-liquid', liquid['mp-liquid'], capacity.mpLiquidCapacity_m3_per_s],
    ] as const
    for (const [phase, inflow, limit] of legs) {
      if (inflow === undefined) {
        notEvaluated.push({ code: 'capacity_exceeded', rule: 'AR-05', scope: `${phase} at hub ${id}`, reason: `op01-s-separation-s2#stageLiquidAtPoint holds no ${phase} at ${point} with producers ${producers.join(', ')}` })
      } else if (inflow > limit) {
        refusals.push(refusal('capacity_exceeded', 'AR-05', id, ['operatingPoint', 'fieldLifePoint'], `hub ${id} ${phase} inflow exceeds capacity class ${capacity.classId}`))
      }
    }
  }
  return { refusals, notEvaluated }
}

/** AR-06 supply leg: a connected wellhead outlet is MEG-inhibited (D7), so it needs the umbilical from the same hub. */
// spec: field/assembly-rules.md#ar-06-meg-recovery
export const megSupplyRefusals = (field: Field, matched: ReadonlyArray<FieldConnection>): Refusal[] => {
  const { hubOf } = production(field)
  return wellheads(field).flatMap(well => {
    const id = well.definition.id
    const hub = hubOf.get(id)
    if (hub === undefined || matched.some(c => c.connectionKind === 'chemical-umbilical' && c.to.plantId === id && c.from.plantId === hub)) return []
    return [refusal('meg_supply_missing', 'AR-06', id, ['ports', 'chem-in'], `wellhead ${id} production outlet is MEG-inhibited (D7) but has no lean-MEG supply from hub ${hub}`)]
  })
}

/** AR-07: the selector, then the fully rated line and the hub-end break; `hipps` has no unprotected length in S2, so a
 * line below the closed-in pressure fails closed. */
// spec: field/assembly-rules.md#ar-07-overpressure
// spec: field/assembly-rules.md#s2-limits-per-rule
export const overpressureRefusals = (field: Field, inputs: FieldRuleInputs): Refusal[] => {
  const { byWell } = production(field)
  const stack = (volumeId: string) => inputs.stacks.find(element => element.volumeId === volumeId)
  const line = stack(inputs.lineVolumeId)
  const reception = stack(inputs.receptionVolumeId)
  return wellheads(field).flatMap(well => (byWell.get(well.definition.id) ?? []).flatMap(c => {
    const id = well.definition.id
    if (!inputs.overpressureOptions.includes(well.overpressureProtection ?? '')) {
      return [refusal('overpressure_unprotected', 'AR-07', id, ['overpressureProtection'], `wellhead ${id} production connection ${c.itemId} is neither fully rated nor HIPPS-protected`)]
    }
    const out: Refusal[] = []
    if (line === undefined || line.designPressure_Pa < inputs.closedIn_Pa) {
      out.push(refusal('overpressure_rating_insufficient', 'AR-07', c.itemId, ['designPressure_Pa'], `connection ${c.itemId} local design pressure at ${inputs.lineVolumeId} is below the shut-in pressure of wellhead ${id}`))
    }
    if (reception === undefined || !(reception.designPressure_Pa >= inputs.closedIn_Pa || reception.reliefBasis === 'flow')) {
      out.push(refusal('overpressure_rating_insufficient', 'AR-07', c.itemId, ['to', 'portId'], `hub inlet reception ${inputs.receptionVolumeId} is neither rated for the shut-in pressure of wellhead ${id} nor flow-relieved`))
    }
    return out
  }))
}
