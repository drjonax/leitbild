// The table the simple separation runs on: Silvia's steady state at one point, read from the pages. The streams stand in
// op01-field-hot-reference at a field point and in op01-hot-reference at Silvia's own; what the field reference leaves
// out (20VA001, valve openings, controller outputs) is taken at Silvia's own point. Nothing here is solved: each vessel's
// oil outflow closes its balance, so that the table is steady to rounding.
import { op01FieldHotReference } from '../../../blocks/op01-field-hot-reference.ts'
import { op01HotReference } from '../../../blocks/op01-hot-reference.ts'
import { one } from '../../../blocks/reader.ts'
import type { PropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { faceOf } from '../subsystem-f2.ts'
import type { PhaseValues } from './part.ts'

/** Silvia's own life point, and the field point where her hub inlet runs; without one she runs on her own wells alone. */
export interface SeparationPoint { readonly fieldLifePoint: string; readonly pointId?: string | undefined }
export interface VesselState { readonly pressure_Pa: number; readonly temperature_K: number; readonly density_kg_per_m3: PhaseValues; readonly gasGamma: number; readonly levels: Readonly<Record<string, number>> }
/** Which share of the oil that comes into a vessel ends as gas, oil and water there. */
export type Split = PhaseValues
export interface SeparationReference {
  readonly point: SeparationPoint
  readonly vessels: Readonly<Record<'20VA001' | '20VA002' | '20VA003' | '20VA004', VesselState>>
  /** What the steady state sends through each connection, kg/s per phase as it leaves the giving side. */
  readonly streams: Readonly<Record<string, PhaseValues>>
  readonly splits: Readonly<Record<'20VA002' | '20VA003' | '20VA004', Split>>
  readonly pumpFlow_m3_per_s: number
}
type Row = Readonly<Record<string, unknown>>
type StreamRow = { readonly streamId: string; readonly tag: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly massFlow_kg_per_s: number; readonly gasMassFlow_kg_per_s: number; readonly oilMassFlow_kg_per_s: number; readonly moleFraction_mol_per_mol: ReadonlyArray<number> }

/** A stream at the point: the field's row where there is one, else Silvia's own; undefined where neither has it. */
// spec: model/hot-reference.md#hot-reference-point-and-field-life-points
export const streamAt = (streamId: string, point: SeparationPoint): StreamRow | undefined =>
  (op01FieldHotReference.get('fieldStreams') as unknown as ReadonlyArray<StreamRow & { readonly pointId: string }>).find(s => s.streamId === streamId && s.pointId === point.pointId)
  ?? (op01HotReference.get('streams') as unknown as ReadonlyArray<StreamRow & { readonly fieldLifePoint: string }>).find(s => s.streamId === streamId && s.fieldLifePoint === point.fieldLifePoint)
/** A number the reference gives of an equipment item at the point (as `streamAt`). */
// spec: model/hot-reference.md#hot-reference-point-and-field-life-points
export const equipmentAt = (tag: string, key: string, point: SeparationPoint): number | undefined => {
  const rows = [...(op01FieldHotReference.get('fieldEquipment') as ReadonlyArray<Row>).filter(e => e.tag === `OP01.S.${tag}` && e.pointId === point.pointId),
    ...(op01HotReference.get('equipment') as ReadonlyArray<Row>).filter(e => e.tag === tag && e.fieldLifePoint === point.fieldLifePoint)]
  return rows.map(r => r[key]).find((v): v is number => typeof v === 'number')
}

// spec: model/hot-reference.md#hot-reference-point-and-field-life-points
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const separationReference = (point: SeparationPoint, table: PropertyTableS2): SeparationReference => {
  const stream = (id: string) => streamAt(id, point) ?? one([], () => false, `the stream ${id} at ${point.pointId ?? point.fieldLifePoint}`) as never
  const kg = (id: string) => streamAt(id, point)?.massFlow_kg_per_s ?? 0
  const level = (tag: string, key: string) => equipmentAt(tag, key, point) ?? one([], () => false, `the ${key} of ${tag} at ${point.pointId ?? point.fieldLifePoint}`) as never
  const [gas, oil, water] = (['gas', 'oil', 'water'] as const).map(phase => (flow: number): PhaseValues => ({ gas: 0, oil: 0, water: 0, [phase]: flow })) as [(f: number) => PhaseValues, (f: number) => PhaseValues, (f: number) => PhaseValues]
  const hot = point.pointId === undefined ? undefined : stream('20HA5001-outlet')
  const hub: PhaseValues = hot === undefined ? oil(0) : { gas: hot.gasMassFlow_kg_per_s, oil: hot.oilMassFlow_kg_per_s, water: hot.massFlow_kg_per_s - hot.gasMassFlow_kg_per_s - hot.oilMassFlow_kg_per_s }
  const [hpOil, mpReturn, lpReturn2, lpReturn3, recycle] = [kg('20VA001-oil'), kg('27VG001-liquid'), kg('23VG002-liquid'), kg('23VG003-liquid'), kg('20FV4001-recycle')]
  const [mpGas, mpWater, lpGas, dryWater] = [kg('20VA002-gas'), kg('20VA002-water'), kg('20VA003-gas'), kg('20VA004-water')]
  const mpIn = hpOil + hub.oil + mpReturn, mpOil = mpIn + hub.gas + hub.water - mpGas - mpWater
  const lpIn = mpOil + lpReturn2 + lpReturn3, dryIn = lpIn - lpGas
  const split = (of: number, gasOut: number, waterOut: number): Split => ({ gas: gasOut / of, water: waterOut / of, oil: 1 - (gasOut + waterOut) / of })
  const pumpFlow_m3_per_s = level('20PA001A', 'volumeFlow_m3_per_s'), pumped = (dryIn + recycle) / pumpFlow_m3_per_s
  const vessel = (tag: string, at: StreamRow, levels: ReadonlyArray<string>, oil_kg_per_m3?: number): VesselState => {
    const face = faceOf(table, `OP01.S.${tag}`), density = (phase: 'gas' | 'oil' | 'aqueous') => face.propertyAt(phase, 'density_kg_per_m3', at.pressure_Pa, at.temperature_K), full = tag === '20VA004'
    return {
      pressure_Pa: at.pressure_Pa, temperature_K: at.temperature_K, gasGamma: full ? Number.NaN : face.gasGammaAt(at.pressure_Pa, at.temperature_K).gamma,
      density_kg_per_m3: { gas: full ? Number.NaN : density('gas'), oil: oil_kg_per_m3 ?? density('oil'), water: density('aqueous') },
      levels: Object.fromEntries(levels.map(key => [key, level(tag, key)])),
    }
  }
  return {
    point, pumpFlow_m3_per_s,
    vessels: {
      '20VA001': vessel('20VA001', stream('20VA001-gas'), ['liquidLevel_m', 'interfaceLevel_m', 'oilBayLevel_m']),
      '20VA002': vessel('20VA002', stream('20VA002-gas'), ['liquidLevel_m', 'interfaceLevel_m', 'oilBayLevel_m']),
      // The oil from the low-pressure separator on has the density that the pump's flow is stated at.
      '20VA003': vessel('20VA003', stream('20VA003-gas'), ['liquidLevel_m'], pumped),
      '20VA004': vessel('20VA004', stream('20VA004-oil'), ['interfaceLevel_m'], pumped),
    },
    streams: {
      'wells': { gas: kg('20VA001-gas'), oil: hpOil, water: kg('20VA001-water') }, 'hp-gas': gas(kg('20VA001-gas')), 'hp-oil': oil(hpOil), 'hp-water': water(kg('20VA001-water')),
      'hub-condensate': hub, 'mp-return': oil(mpReturn), 'mp-gas': gas(mpGas), 'mp-oil': oil(mpOil), 'mp-water': water(mpWater),
      'lp-return-2': oil(lpReturn2), 'lp-return-3': oil(lpReturn3), 'lp-gas': gas(lpGas), 'lp-liquid': oil(dryIn + recycle), 'recycle': oil(recycle),
      'stabilised-oil': oil(dryIn - dryWater), 'coalescer-water': water(dryWater),
    },
    // What comes back from the scrubbers is taken as oil: its water is within what the split makes.
    splits: { '20VA002': split(mpIn, mpGas - hub.gas, mpWater - hub.water), '20VA003': split(lpIn, lpGas, 0), '20VA004': split(dryIn, 0, dryWater) },
  }
}
