// HY-7 drift closure of the line's faces (FA, xbuild 2026-12-12-s2, case-RC-47). Seabed faces (|sin θ| below
// `nearHorizontalSine`) take (a): the slip s and HY-6's wall shear tabulated once at init from the HY-6 wavy balance
// (Taitel–Dukler with Andritsos–Hanratty interfacial friction) at the line's mean state, (b) at nodes where HY-6 has no
// root or Kelvin–Helmholtz fails; the runtime interpolates bilinearly in (ln α_l, ln |j|), and below the table's |j|
// floor tapers s and τ linearly to zero (CDR). Riser faces take (b) Nicklin with the homogeneous wall friction of HY-2.
// Constants and grids from blocks/line-closure-inputs.ts (D2-09). A liquid fraction or |j| outside the grid reads its
// edge (CDR *Slip closure of the line*, `tableInterpolation`), so a line cell that dries out or runs nearly full goes on.
import type { LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { standardGravity_m_per_s2 as g } from './vessel.ts'

/** The phase properties the (a) table is built at: the line's mean state on `cg-wellstream` (plan-RC-47 Line). */
export interface DriftMeanState {
  readonly gasDensity_kg_per_m3: number
  readonly liquidDensity_kg_per_m3: number
  readonly gasViscosity_Pa_s: number
  readonly liquidViscosity_Pa_s: number
}

export interface DriftTableInputs {
  readonly innerDiameter_m: number
  readonly wallRoughness_m: number
  readonly mean: DriftMeanState
  /** sin θ of every near-horizontal face; a table is built for each value and its negative (flow either way). */
  readonly sines: ReadonlyArray<number>
  readonly closure: LineClosureInputs
}

/** The (a) table: s (m/s) and τ (Pa/m) at the log-spaced (α_l, |j|) nodes per flow-direction sine. */
export interface DriftTable {
  readonly inputs: DriftTableInputs
  readonly logHoldup: readonly [number, number, number]
  readonly logFlux: readonly [number, number, number]
  readonly bySine: ReadonlyMap<number, { readonly s: Float64Array; readonly tau: Float64Array; readonly nodesFromA: number }>
}

/** s, and τ_f (Pa/m, signed with j) where the closure gives one: (a) carries HY-6's wall shear; (b) leaves τ to HY-2. */
export interface DriftAtFace { readonly s_m_per_s: number; readonly tau_Pa_per_m?: number | undefined; readonly closure: '(a)' | '(b)' }

/** Root of f on [a, b] with f(a) f(b) < 0 (Illinois regula falsi); `undefined` when the ends do not bracket a root. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const bracketedRoot = (f: (x: number) => number, a: number, b: number, tolerance: number): number | undefined => {
  let [fa, fb] = [f(a), f(b)]
  if (!(fa * fb <= 0)) return undefined
  if (fa === 0) return a
  let [side, previous] = [0, a]
  for (let iteration = 0; iteration < 200; iteration++) { // xbuild:literal iteration cap of a bracketing solver
    const x = (a * fb - b * fa) / (fb - fa)
    const fx = f(x)
    if (fx === 0 || Math.abs(x - previous) <= tolerance + 4 * Number.EPSILON * Math.abs(x)) return x // xbuild:literal a few ulps of x
    if (fx * fb < 0) { [a, fa] = [b, fb]; side = 0 } else if (side === -1) fa /= 2
    else side = -1
    ;[b, fb, previous] = [x, fx, x]
  }
  throw new Error(`unsupported: root on [${a}, ${b}] did not converge`)
}

/** Darcy friction factor: Colebrook at relative roughness ε/D, Hagen–Poiseuille 64/Re below Re 2000 (as the receipt). */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const colebrook = (reynolds: number, relativeRoughness: number): number => {
  if (!(reynolds > 0)) throw new Error(`unsupported: Colebrook at Reynolds number ${reynolds}`)
  if (reynolds < 2000) return 64 / reynolds // xbuild:literal Hagen–Poiseuille and the laminar limit of calc/cdr-slip-closure-s2/run.py colebrook
  let f = 2 / 100 // xbuild:literal numerical: iteration start; the converged answer does not depend on it (owner Q-LIT-1)
  for (let i = 0; i < 50; i++) { // xbuild:literal fixed-point iterations (contracts to 1e-16 in under 10)
    const next = (-2 * Math.log10(relativeRoughness / 3.7 + 2.51 / (reynolds * Math.sqrt(f)))) ** -2 // xbuild:literal Colebrook (1939) constants
    if (Math.abs(next - f) <= Number.EPSILON * f) return next
    f = next
  }
  return f
}

/** (b) Nicklin: s = ((C0 − 1) j + c √(gD) sin θ)/max(α_l, floor) (the floor is the receipt's input, D2-09). */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const nicklinDrift = (closure: LineClosureInputs, D: number, liquidFraction: number, j: number, sinTheta: number): number =>
  ((closure.nicklin.C0 - 1) * j + closure.nicklin.driftCoefficient * Math.sqrt(g * D) * sinTheta) / Math.max(liquidFraction, closure.holdupFloorForDivision)

/** HY-2 homogeneous wall friction per volume, Pa/m, signed with j: f ρ_m j|j|/(2D), f Colebrook on the mixture Re. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const homogeneousFriction = (D: number, roughness_m: number, density: number, viscosity: number, j: number): number => {
  const reynolds = density * Math.abs(j) * D / viscosity
  if (reynolds < 2000) return 32 * viscosity * j / (D * D) // xbuild:literal laminar 64/Re written out (no division at j = 0)
  return colebrook(reynolds, roughness_m / D) * density * j * Math.abs(j) / (2 * D)
}

const segment = (D: number, ht: number) => {
  const d = 2 * Math.acos(1 - 2 * ht)
  const A = Math.PI * D * D / 4 // xbuild:literal circle area
  const AL = D * D / 8 * (d - Math.sin(d)) // xbuild:literal HY-6 segment area D²/8 (δ − sin δ)
  const SL = D * d / 2
  return { A, AL, AG: A - AL, SL, SG: Math.PI * D - SL, Si: D * Math.sin(d / 2) }
}

/** HY-6 wavy balance at in-situ liquid fraction α_l and mixture flux j > 0: the gas flow that makes the level an
 * equilibrium gives s and the wall shear; `undefined` where no root exists or Kelvin–Helmholtz fails. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const hy6Wavy = (inputs: DriftTableInputs, liquidFraction: number, j: number, sinTheta: number): { readonly s: number; readonly tau: number } | undefined => {
  const { innerDiameter_m: D, wallRoughness_m: e, mean, closure } = inputs
  const { gasDensity_kg_per_m3: rg, liquidDensity_kg_per_m3: rl } = mean
  const ht = bracketedRoot(h => segment(D, h).AL / segment(D, h).A - liquidFraction, 0, 1, Number.EPSILON)
  if (ht === undefined) throw new Error(`unsupported: liquid fraction ${liquidFraction} has no level`)
  const geo = segment(D, ht)
  const transition = closure.andritsosHanratty.transition_m_per_s * Math.sqrt(closure.andritsosHanratty.gasDensityAtm_kg_per_m3 / rg)
  const parts = (QG: number) => {
    const [uL, uG] = [(geo.A * j - QG) / geo.AL, QG / geo.AG]
    const [DL, DG] = [4 * geo.AL / geo.SL, 4 * geo.AG / (geo.SG + geo.Si)] // xbuild:literal hydraulic diameters 4A/S
    const fL = colebrook(rl * Math.abs(uL) * DL / mean.liquidViscosity_Pa_s, e / DL) / 4 // xbuild:literal Fanning = Darcy/4
    const fG = colebrook(rg * Math.abs(uG) * DG / mean.gasViscosity_Pa_s, e / DG) / 4 // xbuild:literal Fanning = Darcy/4
    const jg = QG / geo.A
    const fi = jg > transition ? fG * (1 + closure.andritsosHanratty.factor * Math.sqrt(ht) * (jg / transition - 1)) : fG
    return { uL, uG, tWL: fL * rl * uL * Math.abs(uL) / 2, tWG: fG * rg * uG * Math.abs(uG) / 2, ti: fi * rg * (uG - uL) * Math.abs(uG - uL) / 2 }
  }
  const residual = (QG: number) => {
    const p = parts(QG)
    return p.tWG * geo.SG / geo.AG - p.tWL * geo.SL / geo.AL + p.ti * geo.Si * (1 / geo.AL + 1 / geo.AG) - (rl - rg) * g * sinTheta
  }
  const Qm = geo.A * j
  const offset = 1e-9 // xbuild:literal bracket ends Q_m·1e-9 and Q_m(1 − 1e-9) of calc/cdr-slip-closure-s2/run.py hy6_at
  const QG = bracketedRoot(residual, Qm * offset, Qm * (1 - offset), Qm * Number.EPSILON)
  if (QG === undefined) return undefined
  const p = parts(QG)
  const kelvinHelmholtz = (1 - ht) * Math.sqrt((rl - rg) * g * Math.sqrt(1 - sinTheta * sinTheta) * geo.AG / (rg * geo.Si))
  if (!(p.uG < kelvinHelmholtz)) return undefined
  return { s: (QG / (geo.A * (1 - liquidFraction)) - j) / liquidFraction, tau: (p.tWL * geo.SL + p.tWG * geo.SG) / geo.A }
}

const logGrid = (grid: readonly [number, number, number]): readonly [number, number, number] => [Math.log(grid[0]), Math.log(grid[1]), grid[2]]
const node = (grid: readonly [number, number, number], k: number): number => Math.exp(grid[0] + (grid[1] - grid[0]) * k / (grid[2] - 1))

/** The (a) table at init (CDR, *Slip closure of the line*): HY-6 per node, (b) and HY-2 shear where (a) fails. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const buildDriftTable = (inputs: DriftTableInputs): DriftTable => {
  const { closure, innerDiameter_m: D, mean } = inputs
  const [logHoldup, logFlux] = [logGrid(closure.tableHoldup), logGrid(closure.tableMixtureFlux_m_per_s)]
  const [na, nj] = [logHoldup[2], logFlux[2]]
  const bySine = new Map<number, { s: Float64Array; tau: Float64Array; nodesFromA: number }>()
  for (const sine of new Set(inputs.sines.flatMap(x => [x, -x]))) {
    if (!(Math.abs(sine) < closure.nearHorizontalSine)) throw new Error(`unsupported: HY-7 (a) on a face with |sin θ| ${Math.abs(sine)}, not near-horizontal`)
    const [s, tau] = [new Float64Array(na * nj), new Float64Array(na * nj)]
    let nodesFromA = 0
    for (let ia = 0; ia < na; ia++) for (let ij = 0; ij < nj; ij++) {
      const [aL, j] = [node(logHoldup, ia), node(logFlux, ij)]
      const a = hy6Wavy(inputs, aL, j, sine)
      const rho = mean.liquidDensity_kg_per_m3 * aL + mean.gasDensity_kg_per_m3 * (1 - aL)
      const mu = mean.liquidViscosity_Pa_s * aL + mean.gasViscosity_Pa_s * (1 - aL)
      if (a !== undefined) nodesFromA++
      s[ia * nj + ij] = a?.s ?? nicklinDrift(closure, D, aL, j, sine)
      tau[ia * nj + ij] = a?.tau ?? homogeneousFriction(D, inputs.wallRoughness_m, rho, mu, j)
    }
    bySine.set(sine, { s, tau, nodesFromA })
  }
  return { inputs, logHoldup, logFlux, bySine }
}

/** Cell and share of x on a log grid; x outside the grid is clipped to its edge (no liquid reads the first node; the
 * flash leaves a dry cell a liquid fraction of ±1e-14). */
const position = (grid: readonly [number, number, number], x: number, what: string): readonly [number, number] => {
  if (Number.isNaN(x)) throw new Error(`unsupported: ${what} ${x} in the HY-7 (a) table`)
  const last = grid[2] - 1
  const u = Math.min(Math.max((Math.log(Math.max(x, 0)) - grid[0]) / (grid[1] - grid[0]) * last, 0), last)
  const k = Math.min(Math.floor(u), last - 1)
  return [k, u - k]
}

/** s and τ at a face from its class: (a) interpolated with the taper below the |j| floor; (b) Nicklin on risers. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const driftAtFace = (table: DriftTable, faceClass: 'seabed' | 'riser', sinTheta: number, liquidFraction: number, j: number): DriftAtFace => {
  const { closure, innerDiameter_m: D } = table.inputs
  if (faceClass === 'riser') return { s_m_per_s: nicklinDrift(closure, D, liquidFraction, j, sinTheta), closure: '(b)' }
  const sign = j < 0 ? -1 : 1
  const entry = table.bySine.get(sign * sinTheta)
  if (entry === undefined) throw new Error(`unsupported: no HY-7 (a) table for sin θ ${sign * sinTheta}`)
  const floor = closure.tableMixtureFlux_m_per_s[0]
  const taper = Math.min(Math.abs(j) / floor, 1)
  const [ia, fa] = position(table.logHoldup, liquidFraction, 'liquid fraction')
  const [ij, fj] = position(table.logFlux, Math.max(Math.abs(j), floor), '|j|')
  const nj = table.logFlux[2]
  const at = (v: Float64Array) => (1 - fa) * ((1 - fj) * v[ia * nj + ij]! + fj * v[ia * nj + ij + 1]!) + fa * ((1 - fj) * v[(ia + 1) * nj + ij]! + fj * v[(ia + 1) * nj + ij + 1]!)
  return { s_m_per_s: sign * taper * at(entry.s), tau_Pa_per_m: sign * taper * at(entry.tau), closure: '(a)' }
}
