// The S2 face's stencil (NUM, case-RC-47): the cell of (p, T) on one family base, its bilinear weights in (ln p, T)
// with their derivatives, the corner checks every read makes (failed node, validity-event cell), properties over the
// present corners with the weights renormalised (incipient and stable-absent corners dropped), and corner ln K: the
// node's own, or at a flagged corner of a mixed cell the plane through the receipt's `fromNodes` (the generator's
// `corner_lnK`: where the reference is flagged, the first carried phase is extrapolated and the other keeps its node
// ratio to it). Nothing is clamped or defaulted; every gap raises.
import type { PackedRows, ShapedFamilyS2, TablePhaseS2 } from '../../../blocks/reader.ts'
import { TableValueRefused } from '../table-reader.ts'
import { ValidityEvent } from '../validity.ts'
import { unsupported } from '../../unsupported.ts'

export const phasesS2: ReadonlyArray<TablePhaseS2> = ['gas', 'oil', 'aqueous']
export interface GridS2 { readonly pressure_Pa: ReadonlyArray<number>; readonly temperature_K: ReadonlyArray<number> }

/** Corners [i,j], [i+1,j], [i,j+1], [i+1,j+1]: node index, bilinear weight, ∂weight/∂ln p, ∂weight/∂T. */
export interface S2Cell {
  readonly family: ShapedFamilyS2
  readonly i: number
  readonly j: number
  readonly nodes: readonly [number, number, number, number]
  readonly weight: readonly [number, number, number, number]
  readonly dLnP: readonly [number, number, number, number]
  readonly dT: readonly [number, number, number, number]
}

const interval = (grid: ReadonlyArray<number>, x: number, what: string): number => {
  const last = grid.length - 1
  if (!(x >= grid[0]! && x <= grid[last]!)) throw new ValidityEvent('outside-table', `${what} ${x} outside the table grid [${grid[0]}, ${grid[last]}]`)
  let i = 0
  while (i < last - 1 && x > grid[i + 1]!) i++
  return i
}

const eventsOf = new WeakMap<ShapedFamilyS2, ReadonlyMap<string, ReadonlyArray<{ readonly phase: string; readonly reason: string }>>>()
const cellEvents = (family: ShapedFamilyS2) => {
  let known = eventsOf.get(family)
  if (known === undefined) {
    const map = new Map<string, Array<{ phase: string; reason: string }>>()
    for (const e of family.cells.validityEvent) map.set(`${e.i},${e.j}`, [...(map.get(`${e.i},${e.j}`) ?? []), { phase: e.phase, reason: e.reason }])
    eventsOf.set(family, (known = map))
  }
  return known
}

// perf-props: the last cell read, kept with its (p, T): a flash reads the K-set and every property of one (p, T) in turn.
let last: { readonly grid: GridS2; readonly pressure_Pa: number; readonly temperature_K: number; readonly cell: S2Cell } | undefined
/** The cell holding (p, T). Outside the grid: `outside-table`; a failed corner: `failed-node` for every phase. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const locateCell = (family: ShapedFamilyS2, grid: GridS2, pressure_Pa: number, temperature_K: number): S2Cell => {
  if (last !== undefined && last.pressure_Pa === pressure_Pa && last.temperature_K === temperature_K && last.cell.family === family && last.grid === grid) return last.cell
  const cell = cellOf(family, grid, pressure_Pa, temperature_K)
  last = { grid, pressure_Pa, temperature_K, cell }
  return cell
}
const cellOf = (family: ShapedFamilyS2, grid: GridS2, pressure_Pa: number, temperature_K: number): S2Cell => {
  const i = interval(grid.pressure_Pa, pressure_Pa, 'pressure_Pa')
  const j = interval(grid.temperature_K, temperature_K, 'temperature_K')
  const nT = grid.temperature_K.length
  const nodes = [i * nT + j, (i + 1) * nT + j, i * nT + j + 1, (i + 1) * nT + j + 1] as const
  const { gas, oil, aqueous } = family.presence
  let failed: number | undefined
  for (let k = 0; k < 4 && failed === undefined; k++) { const n = nodes[k]!; if (gas[n] === -2 || oil[n] === -2 || aqueous[n] === -2) failed = n } // xbuild:literal four corners; presence code of a failed node
  if (failed !== undefined) throw new ValidityEvent('failed-node', `cell [${i},${j}, ${family.familyId}]: corner node ${failed} failed (${family.failedNode[String(failed)] ?? 'no code recorded'})`)
  const L = Math.log(grid.pressure_Pa[i + 1]! / grid.pressure_Pa[i]!)
  const dTj = grid.temperature_K[j + 1]! - grid.temperature_K[j]!
  const u = Math.log(pressure_Pa / grid.pressure_Pa[i]!) / L
  const w = (temperature_K - grid.temperature_K[j]!) / dTj
  return {
    family, i, j, nodes,
    weight: [(1 - u) * (1 - w), u * (1 - w), (1 - u) * w, u * w],
    dLnP: [-(1 - w) / L, (1 - w) / L, -w / L, w / L],
    dT: [-(1 - u) / dTj, -u / dTj, (1 - u) / dTj, u / dTj],
  }
}

const cellKey = (i: number, j: number): number => i * 2 ** 16 + j // xbuild:literal two indices in one number
const listedOf = new WeakMap<ShapedFamilyS2, Set<number>>()
/** Raises `validity-event-cell` where the receipt lists the cell for `phase` or for all phases ('any': any entry). */
// spec: model/phase-properties.md#phase-presence
export const assertCellClean = (cell: S2Cell, phase: TablePhaseS2 | 'any'): void => {
  const { family } = cell
  let listed = listedOf.get(family)
  if (listed === undefined) { listed = new Set(family.cells.validityEvent.map(e => cellKey(e.i, e.j))); listedOf.set(family, listed) }
  if (!listed.has(cellKey(cell.i, cell.j))) return
  const hit = (cellEvents(family).get(`${cell.i},${cell.j}`) ?? []).filter(e => phase === 'any' || e.phase === 'all' || e.phase === phase)
  if (hit.length > 0) throw new ValidityEvent('validity-event-cell', `cell [${cell.i},${cell.j}, ${cell.family.familyId}] (${hit.map(e => `${e.phase}: ${e.reason}`).join('; ')})`)
}

const caloric = new Set(['enthalpy_J_per_kg', 'entropy_J_per_kg_K'])
const rowValue = (rows: PackedRows, n: number, column: number): number => {
  const r = rows.rowOf[n]!
  return r < 0 ? Number.NaN : rows.values[r * rows.width + column]!
}

/** A field (column of `props`) of `phase` over the corners where the phase is present, weights renormalised, with
 * ∂/∂ln p and ∂/∂T of the same route. `log`: interpolate ln of the field (viscosity). A non-finite h or s at a used
 * corner is `null-caloric-value` (D-31); any other non-finite value is refused (D-20). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const presentBlend = (cell: S2Cell, phase: TablePhaseS2, field: string, column: number, log = false): { readonly value: number; readonly dLnP: number; readonly dT: number } => {
  const present = cell.family.presence[phase], { rowOf, values, width } = cell.family.props[phase], { nodes, weight, dLnP, dT } = cell
  let total = 0, sum = 0, dPw = 0, dPv = 0, dTw = 0, dTv = 0
  let refused: string[] | undefined
  for (let k = 0; k < 4; k++) { // xbuild:literal the four corners
    const n = nodes[k]!
    if (present[n] !== 1) continue
    const r = rowOf[n]!, raw = r < 0 ? Number.NaN : values[r * width + column]!
    if (!Number.isFinite(raw)) { (refused ??= []).push(`node ${n}`); continue }
    const v = log ? Math.log(raw) : raw
    total += weight[k]!; sum += weight[k]! * v
    dPw += dLnP[k]!; dPv += dLnP[k]! * v; dTw += dT[k]!; dTv += dT[k]! * v
  }
  if (refused !== undefined) {
    const where = `${cell.family.familyId} ${phase} ${field}, cell [${cell.i},${cell.j}]`
    if (caloric.has(field)) throw new ValidityEvent('null-caloric-value', `null caloric value in ${where} at ${refused.join(', ')} (D-31)`)
    throw new TableValueRefused(where, refused)
  }
  if (!(total > 0)) throw new ValidityEvent('presence-mismatch', `no weighted corner of cell [${cell.i},${cell.j}, ${cell.family.familyId}] carries ${phase} as present`)
  const value = sum / total
  return { value, dLnP: (dPv - value * dPw) / total, dT: (dTv - value * dTw) / total }
}

/** The difference value(a) − value(b) of one field on `presentBlend`'s route, for two states in one cell or in two cells
 * that share an edge, taken on the weights and not on the two values: (w_a − w_b) over the corners, times the corner's
 * distance from value(b). It keeps its digits where the states are close. On a shared edge the far corners weigh
 * nothing, so both cells give the same value there and the two parts add. `undefined`: the cells share no edge. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const blendDifference = (a: S2Cell, b: S2Cell, grid: GridS2, phase: TablePhaseS2, field: string, column: number, at: readonly [number, number], bt: readonly [number, number]): number | undefined => {
  const [di, dj] = [a.i - b.i, a.j - b.j]
  if (Math.abs(di) + Math.abs(dj) > 1) return undefined
  const inCell = (cell: S2Cell, [pa, Ta]: readonly [number, number], [pb, Tb]: readonly [number, number]): number | undefined => {
    const L = Math.log(grid.pressure_Pa[cell.i + 1]! / grid.pressure_Pa[cell.i]!), dTj = grid.temperature_K[cell.j + 1]! - grid.temperature_K[cell.j]!
    const du = Math.log1p((pa - pb) / pb) / L, dw = (Ta - Tb) / dTj
    const ub = Math.log(pb / grid.pressure_Pa[cell.i]!) / L, wb = (Tb - grid.temperature_K[cell.j]!) / dTj
    const [ua, wa] = [ub + du, wb + dw]
    const weightB = [(1 - ub) * (1 - wb), ub * (1 - wb), (1 - ub) * wb, ub * wb], change = [-du * (1 - wa) - dw * (1 - ub), du * (1 - wa) - dw * ub, -du * wa + dw * (1 - ub), du * wa + dw * ub]
    let [totalA, totalB, sumB] = [0, 0, 0]
    const used: Array<readonly [number, number]> = []
    cell.nodes.forEach((n, k) => {
      if (cell.family.presence[phase][n] !== 1) return
      const v = rowValue(cell.family.props[phase], n, column)
      used.push([k, v]); totalB += weightB[k]!; totalA += weightB[k]! + change[k]!; sumB += weightB[k]! * v
    })
    if (!(totalA > 0 && totalB > 0)) return undefined
    const difference = used.reduce((sum, [k, v]) => sum + change[k]! * (v - sumB / totalB), 0) / totalA
    return Number.isFinite(difference) ? difference : undefined
  }
  if (di === 0 && dj === 0) return inCell(a, at, bt)
  // The point on the shared edge: the grid line, and the other coordinate of state a.
  const edge: readonly [number, number] = di !== 0 ? [grid.pressure_Pa[Math.max(a.i, b.i)]!, at[1]] : [at[0], grid.temperature_K[Math.max(a.j, b.j)]!]
  const [first, second] = [inCell(a, at, edge), inCell(b, edge, bt)]
  return first === undefined || second === undefined ? undefined : first + second
}

const tiny = 1e-300 // xbuild:literal the generator's floor on a mole fraction before ln (run.py lnK_at)
const carried = (family: ShapedFamilyS2, n: number, phase: TablePhaseS2): boolean => family.presence[phase][n]! >= 0

/** ln(x_a / x_ref) per table component at node n, from ln K against the gas, or the node compositions where the gas
 * is stable-absent; undefined where the node does not carry both. */
const pairLnK = (family: ShapedFamilyS2, n: number, a: TablePhaseS2, ref: TablePhaseS2, width: number): Float64Array | undefined => {
  if (!carried(family, n, a) || !carried(family, n, ref)) return undefined
  const out = new Float64Array(width)
  if (carried(family, n, 'gas')) {
    for (const [phase, sign] of [[a, 1], [ref, -1]] as const) {
      if (phase === 'gas') continue
      const rows = family.lnK[phase]
      if (rows.rowOf[n]! < 0) return undefined
      for (let c = 0; c < width; c++) out[c]! += sign * rowValue(rows, n, c)
    }
    return out
  }
  const [xa, xr] = [family.composition[a], family.composition[ref]]
  if (xa.rowOf[n]! < 0 || xr.rowOf[n]! < 0) return undefined
  for (let c = 0; c < width; c++) out[c] = Math.log(Math.max(rowValue(xa, n, c), tiny)) - Math.log(Math.max(rowValue(xr, n, c), tiny))
  return out
}

const extrapolatedOf = new WeakMap<ShapedFamilyS2, ReadonlyMap<string, ReadonlyArray<readonly [number, number]>>>()

/** ln K of `a` against `ref` at corner k of the cell (generator `corner_lnK`). */
const cornerLnK = (cell: S2Cell, k: number, a: TablePhaseS2, ref: TablePhaseS2, grid: GridS2, width: number): Float64Array => {
  const { family } = cell
  const n = cell.nodes[k]!
  const direct = pairLnK(family, n, a, ref, width)
  if (direct !== undefined) return direct
  let entries = extrapolatedOf.get(family)
  if (entries === undefined) extrapolatedOf.set(family, (entries = new Map(family.cells.extrapolatedCorners.map(e => [`${e.cell.join(',')}|${e.corner.join(',')}|${e.phase}`, e.fromNodes]))))
  const nT = grid.temperature_K.length
  const [ki, kj] = [Math.floor(n / nT), n % nT]
  const flagged = carried(family, n, a) ? ref : a
  const where = `corner [${ki},${kj}] of cell [${cell.i},${cell.j}, ${family.familyId}], ${a} against ${ref}`
  const from = entries.get(`${cell.i},${cell.j}|${ki},${kj}|${flagged}`)
  const three = 3 // xbuild:literal a plane needs three nodes (generator `extrapolate`)
  if (from === undefined || from.length !== three) throw new ValidityEvent('corner-without-k', `no extrapolated ln K at ${where}`)
  const r2 = flagged === ref ? phasesS2.find(q => q !== ref && carried(family, n, q)) : a
  if (r2 === undefined) throw new ValidityEvent('corner-without-k', `no carried phase at ${where}`)
  // Barycentric weights of the corner in (ln p, T) over the three nodes: the exact plane through them.
  const xy = from.map(([pi, tj]) => [Math.log(grid.pressure_Pa[pi]!), grid.temperature_K[tj]!] as const)
  const [x0, y0] = [Math.log(grid.pressure_Pa[ki]!), grid.temperature_K[kj]!]
  const [[x1, y1], [x2, y2], [x3, y3]] = xy as [readonly [number, number], readonly [number, number], readonly [number, number]]
  const det = (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1)
  const l2 = ((x0 - x1) * (y3 - y1) - (x3 - x1) * (y0 - y1)) / det
  const l3 = ((x2 - x1) * (y0 - y1) - (x0 - x1) * (y2 - y1)) / det
  const lambda = [1 - l2 - l3, l2, l3]
  const out = new Float64Array(width)
  from.forEach(([pi, tj], m) => {
    const v = pairLnK(family, pi * nT + tj, r2, ref, width)
    if (v === undefined) throw new ValidityEvent('corner-without-k', `extrapolation node [${pi},${tj}] carries no ${r2} against ${ref} for ${where}`)
    for (let c = 0; c < width; c++) out[c]! += lambda[m]! * v[c]!
  })
  if (r2 !== a) {
    const ratio = pairLnK(family, n, a, r2, width)
    if (ratio === undefined) throw new ValidityEvent('corner-without-k', `no node ratio ${a} to ${r2} at ${where}`)
    for (let c = 0; c < width; c++) out[c]! += ratio[c]!
  }
  return out
}

/** What a cell gives every state in it: the phases its split carries (a phase stable-absent at all four corners is held),
 * and per non-reference phase ln K against the first carried one (gas, oil, aqueous order) at its corners, one corner
 * after the other. Built at the cell's first read and kept; a corner without ln K raises at every read. */
interface CellK { readonly phases: ReadonlyArray<TablePhaseS2>; readonly corners: ReadonlyArray<Float64Array | undefined> }
const cellKOf = new WeakMap<ShapedFamilyS2, Map<number, CellK>>()
const cellK = (cell: S2Cell, grid: GridS2, width: number): CellK => {
  let cells = cellKOf.get(cell.family)
  if (cells === undefined) cellKOf.set(cell.family, (cells = new Map()))
  const key = cellKey(cell.i, cell.j), known = cells.get(key)
  if (known !== undefined) return known
  const phases = phasesS2.filter(phase => !cell.nodes.every(n => cell.family.presence[phase][n] === -1))
  if (phases.length === 0) unsupported('a later case (a cell with every phase held)', `a state in cell [${cell.i},${cell.j}, ${cell.family.familyId}], every phase held`)
  const ref = phases[0]!
  const corners = phases.map(a => {
    if (a === ref) return undefined
    const all = new Float64Array(cell.nodes.length * width)
    cell.nodes.forEach((_, k) => all.set(cornerLnK(cell, k, a, ref, grid, width), k * width))
    return all
  })
  const made = { phases, corners }
  cells.set(key, made)
  return made
}

/** The phases the split carries in the cell and, per phase, ln K against the first of them, bilinear over all four
 * corners. */
// spec: model/phase-properties.md#phase-presence
export const cellLnK = (cell: S2Cell, grid: GridS2, width: number): { readonly phases: ReadonlyArray<TablePhaseS2>; readonly lnK: ReadonlyArray<Float64Array> } => {
  const { phases, corners } = cellK(cell, grid, width), { weight } = cell
  const lnK = corners.map(all => {
    const row = new Float64Array(width)
    if (all !== undefined) for (let k = 0, at = 0; k < 4; k++) { const w = weight[k]!; for (let c = 0; c < width; c++) row[c]! += w * all[at++]! } // xbuild:literal the four corners
    return row
  })
  return { phases, lnK }
}
