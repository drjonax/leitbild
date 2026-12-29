// The S2 table adapter (NUM, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2). Reads the generated S2 table
// (D2-04: a pre-shaped module, checked by the receipt's sha256 over the source table.json) behind the shared
// `PropertyFace`. Records keyed by family over a (p, T, salt) grid; the salt axis has one node, 0, and is read
// degenerate. Phase flags from each node record (`flag`, `present`); incipient corners dropped from the property
// weights; extrapolated-corner K formed from the receipt's `fromNodes`; a failed node makes its cells validity events
// for every phase; a null caloric value the read needs is a validity event (D-31). The S1 reader is not changed.
// c_p is ∂h/∂T of the same bilinear route. Derived γ (D2-13, `derived γ (W2-05)`): per mole of the gas phase, c_v =
// c_p − T v α_p²/κ_T with v = Z R T/p and c_p = ∂(h M)/∂T on the route (NUM-03), bounded by c_v > 0, c_p > c_v, γ ≤
// the S1 generator's bound.
import type { ShapedFamilyS2, TablePhaseS2 } from '../../../blocks/reader.ts'
import { loadPhasePropertiesTableS2, phasePropertiesTableS2Meta as meta } from '../../../blocks/phase-properties-table-s2.ts'
import { op01PropertyMethodS2 } from '../../../blocks/op01-property-method-s2.ts'
import { propertyDerivationBasis } from '../../../blocks/property-derivation-basis.ts'
import { derivedGammaLabel, type FaceField, type PresenceFlag, type PropertyFace } from '../face.ts'
import { isBelowFreezingAqueousNode } from '../freezing.ts'
import { loadPropertyTable } from '../table-reader.ts'
import { inVolume, ValidityEvent } from '../validity.ts'
import { assertCellClean, blendDifference, cellLnK, locateCell, presentBlend, type S2Cell } from './stencil.ts'

/** The S2 table as the adapter holds it: the generated payload (blocks/phase-properties-table-s2.ts, families as
 * `ShapedFamilyS2`) and the volume-to-family map of `op01-property-method-s2#streamFamilies` (W2-06). The adapter is
 * the only reader of `families`. */
export interface PropertyTableS2 {
  readonly id: string
  /** sha256 of the source table.json (the receipt's), as the generated module records it. */
  readonly sha256: string
  readonly components: ReadonlyArray<string>
  readonly grid: { readonly pressure_Pa: ReadonlyArray<number>; readonly temperature_K: ReadonlyArray<number>; readonly aqueousNaClMolality_mol_per_kg: ReadonlyArray<number> }
  readonly volumeFamilies: ReadonlyArray<{ readonly volumeId: string; readonly familyId: string }>
  readonly families: ReadonlyArray<ShapedFamilyS2>
}

/** plan-RC-47 Properties row: the F2 volumes and the F0 split nodes of RF-1 (`rf1-` + the S1 layout family). The line's
 * cells read the line item's face. Each is checked against the family's `volumes` text at load (W2-06, W2-20). */
const volumeMap: ReadonlyArray<readonly [string, string]> = [
  ['OP01.CG.tree-to-choke', 'cg-wellstream'], ['OP01.CG.production-manifold', 'cg-wellstream'], ['OP01.C.rf1-multiphase-pipeline', 'cg-wellstream'],
  ['OP01.S.20VA005', 'cg-wellstream'], ['OP01.S.20VA002', 'hub-mixture'], ['OP01.S.20VA001', 'rf1-well-fluid'], ['OP01.S.20VA003', 'rf1-separator-oil'],
  ['OP01.S.20VA004', 'rf1-stabilised-oil'], ['OP01.S.23VG001', 'rf1-lp-gas'], ['OP01.S.23VG002', 'rf1-lp-gas'], ['OP01.S.23VG003', 'rf1-compressor-stage-gas'],
  ['OP01.S.27VG001', 'rf1-export-gas'],
]

let loaded: PropertyTableS2 | undefined
/** The checked S2 table (sha256 against `receipt:phase-properties-table-s2`), loaded once per caller (SE-27). */
// spec: model/phase-properties.md#carl-gustaf-and-rf-1-table
export const loadPropertyTableS2 = (): PropertyTableS2 => {
  if (loaded !== undefined) return loaded
  const families = loadPhasePropertiesTableS2()
  const declared = op01PropertyMethodS2.get('streamFamilies' as never) as ReadonlyArray<{ readonly familyId: string; readonly volumes: ReadonlyArray<string> }>
  const volumeFamilies = volumeMap.map(([volumeId, familyId]) => {
    const texts = declared.find(f => f.familyId === familyId)?.volumes ?? []
    if (!texts.some(text => text.includes(volumeId) || text.includes(volumeId.replace(/^OP01\.S\./, '')))) throw new Error(`unsupported: ${volumeId} is not named in op01-property-method-s2#streamFamilies[familyId=${familyId}].volumes (W2-06)`)
    if (!families.some(f => f.familyId === familyId)) throw new Error(`unsupported: the S2 table has no family ${familyId}`)
    return { volumeId, familyId }
  })
  return (loaded = { id: meta.receiptId, sha256: meta.tableSha256, components: meta.components, grid: meta.grid, volumeFamilies, families })
}

const presenceName: Readonly<Record<string, PresenceFlag>> = { '1': 'present', '0': 'incipient', '-1': 'stable-absent', '-2': 'failed-node' }

/** Whether a corner of `cell` is a `belowFreezingAqueous` node: the S2 table carries the base's aqueous β, not the tag,
 * so the tag is formed as the page defines it (freezing.ts#isBelowFreezingAqueousNode; CR-33 keys). */
const hasBelowFreezingAqueousCorner = (cell: S2Cell, temperature_K: ReadonlyArray<number>): boolean => {
  const nT = temperature_K.length
  const rows = cell.family.beta.aqueous
  return cell.nodes.some(n => {
    const r = rows.rowOf[n]! // β rows exist only where the base's aqueous phase is in the table's `present`
    return isBelowFreezingAqueousNode(temperature_K[n % nT]!, r < 0 ? undefined : rows.values[r * rows.width]!)
  })
}

type DeclaredFamily = { readonly familyId: string; readonly volumes: ReadonlyArray<string> }
/** The phrase an outlet role takes in a family's `volumes` text (D2-28); a role without one keeps its node's family. */
const rolePhrases: Readonly<Record<string, ReadonlyArray<string>>> = { liquid: ['liquid leg'], water: ['water leg'], aqueous: ['water leg', 'aqueous outlet'], condensate: ['condensate leg'], gas: ['gas outlet line'] }

/** D2-28: the family an outlet stream `<tag>-<role>` is read on, where a family's `volumes` text names both the tag and
 * the role's leg; undefined (the node's family) where none does; two families naming it raise (none is picked). */
// spec: model/phase-properties.md#carl-gustaf-line-hub-inlet-and-rf-1-families
export const streamFamilyOf = (streamId: string): string | undefined => {
  const declared: ReadonlyArray<DeclaredFamily> = op01PropertyMethodS2.get('streamFamilies' as never)
  const m = /^([0-9A-Z]+)-([a-z]+)$/.exec(streamId)
  if (m === null) throw new Error(`unsupported: outlet stream id ${streamId} is not <tag>-<role>`)
  const phrases = rolePhrases[m[2]!] ?? []
  const hits = declared.filter(f => f.volumes.some(text => text.includes(m[1]!) && phrases.some(phrase => text.includes(phrase))))
  if (hits.length > 1) throw new Error(`unsupported: ${streamId} is named by op01-property-method-s2#streamFamilies ${hits.map(f => f.familyId).join(' and ')} (D2-28: none is picked)`)
  return hits[0]?.familyId
}

/** The face of `volumeId` on the S2 table, over `components` (op01-fluid-basis#components order); with `streamFamily`
 * (D2-28) on that family instead of the volume's. */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/phase-properties.md#carl-gustaf-line-hub-inlet-and-rf-1-families
export const s2PropertyFace = (table: PropertyTableS2, components: ReadonlyArray<string>, volumeId: string, streamFamily?: string): PropertyFace => {
  const familyId = streamFamily ?? table.volumeFamilies.find(entry => entry.volumeId === volumeId)?.familyId
  if (familyId === undefined) throw new Error(`unsupported: ${volumeId} has no family on the S2 table (op01-property-method-s2#streamFamilies)`)
  const family = table.families.find(f => f.familyId === familyId) ?? (() => { throw new Error(`unsupported: the S2 table has no family ${familyId}`) })()
  const R = loadPropertyTable().layout['gasConstant_J_per_mol_K'] as number
  if (!(Number.isFinite(R) && R > 0)) throw new Error('unsupported: the S1 layout carries no finite gasConstant_J_per_mol_K (D-21)')
  const width = table.components.length
  const index = components.map(name => table.components.indexOf(name))
  const missing = table.components.filter(name => !components.includes(name))
  if (missing.length > 0) throw new Error(`unsupported: table components ${missing.join(', ')} are not in the component set`)
  const ions = components.flatMap((_, c) => (index[c]! < 0 ? [c] : []))
  // The ions' carrier per row the aqueous phase has in the split; the first entry: no aqueous phase.
  const ionsIn: ReadonlyArray<ReadonlyMap<number, number>> = [-1, 0, 1, 2].map(aqueous => new Map(aqueous < 0 ? [] : ions.map(c => [c, aqueous] as const))) // xbuild:literal the row numbers
  const water = components.indexOf('water')
  const fieldNames = meta.propFields as ReadonlyArray<FaceField>
  const cellAt = (p: number, T: number): S2Cell => locateCell(family, table.grid, p, T)
  const blend = (phase: TablePhaseS2, field: FaceField, p: number, T: number) => {
    const column = fieldNames.indexOf(field)
    if (column < 0) throw new Error(`unsupported: the S2 table carries no ${field}`)
    const cell = cellAt(p, T)
    assertCellClean(cell, phase)
    return presentBlend(cell, phase, field, column, field === 'viscosity_Pa_s')
  }
  const heatCapacityAt = (phase: TablePhaseS2, p: number, T: number) => inVolume(volumeId, () => ({ phase, cp_J_per_kg_K: blend(phase, 'enthalpy_J_per_kg', p, T).dT }))
  return {
    volumeId, familyId, adapter: 'table-s2', tableSha256: table.sha256, gasConstant_J_per_mol_K: R, fields: new Set(fieldNames),
    ksetAt: (p, T) => inVolume(volumeId, () => {
      const cell = cellAt(p, T)
      assertCellClean(cell, 'any')
      const { phases, lnK } = cellLnK(cell, table.grid, width)
      const K = lnK.map((row, j) => {
        const values = new Float64Array(index.length)
        for (let c = 0; c < values.length; c++) { const at = index[c]!; if (at >= 0) values[c] = j === 0 ? 1 : Math.exp(row[at]!) }
        return values
      })
      return {
        outletIds: phases, phases, reference: 0, K, carried: ionsIn[phases.indexOf('aqueous') + 1]!, familyId, cell: [cell.i, cell.j] as const,
        ions, temperature_K: T, belowFreezingAqueousCorner: hasBelowFreezingAqueousCorner(cell, table.grid.temperature_K), water: water < 0 ? undefined : water,
      }
    }),
    presenceAt: (p, T) => inVolume(volumeId, () => {
      const cell = cellAt(p, T)
      const flags = (phase: TablePhaseS2) => cell.nodes.map(n => presenceName[String(family.presence[phase][n])]!) as unknown as readonly [PresenceFlag, PresenceFlag, PresenceFlag, PresenceFlag]
      return { familyId, cell: [cell.i, cell.j] as const, corners: { gas: flags('gas'), oil: flags('oil'), aqueous: flags('aqueous') } }
    }),
    propertyAt: (phase, field, p, T) => inVolume(volumeId, () => {
      const { value } = blend(phase, field, p, T)
      return field === 'viscosity_Pa_s' ? Math.exp(value) : value
    }),
    differenceAt: (phase, field, a, b) => inVolume(volumeId, () => blendDifference(cellAt(...a), cellAt(...b), table.grid, phase, field, fieldNames.indexOf(field), a, b)),
    heatCapacityAt,
    gasGammaAt: (p, T) => inVolume(volumeId, () => {
      // NUM-03 (D2-13): one basis, per mole of the gas phase on the route. Molar volume v = Z R T/p and molar enthalpy
      // h·M, each from its node rows; α_p, κ_T from v, c_p from h·M, so the equilibrium gas's change of composition
      // between nodes enters every derivative the same way (the route holds no other composition). γ needs no M.
      const h = blend('gas', 'enthalpy_J_per_kg', p, T), Z = blend('gas', 'compressibility_fraction', p, T), M = blend('gas', 'molarMass_kg_per_mol', p, T)
      const v = (Z.value * R * T) / p
      const alpha = Z.dT / Z.value + 1 / T // ∂ln v/∂T at p
      const kappa = (1 - Z.dLnP / Z.value) / p // −∂ln v/∂p at T
      const cp = h.dT * M.value + h.value * M.dT
      const cv = cp - (T * v * alpha * alpha) / kappa
      const gamma = cp / cv
      const bound = propertyDerivationBasis.gammaUpperBound.value
      if (!(kappa > 0 && cv > 0 && cp > cv && gamma <= bound)) throw new ValidityEvent('gamma-out-of-bound', `derived γ ${gamma} (c_p ${cp}, c_v ${cv} J/(mol K), κ_T ${kappa}) at (${p} Pa, ${T} K) on ${familyId}: outside c_v > 0, c_p > c_v, γ ≤ ${bound} (${propertyDerivationBasis.gammaUpperBound.source})`)
      // The previous mixed basis (c_p = ∂h/∂T per kg with v per kg at the node M), reported beside it until CR-37.
      const massRoute = (h.dT * M.value) / (h.dT * M.value - (T * v * alpha * alpha) / kappa)
      return { cp_J_per_mol_K: cp, cv_J_per_mol_K: cv, gamma, gammaMassRoute: massRoute, label: derivedGammaLabel }
    }),
  }
}
