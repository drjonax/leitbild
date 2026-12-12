// The UV and PS solves on a property face (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). OE-03:
// for a conserved (N, U) in a fixed V, find (p, T) such that the online split's phases fill V and hold U, with each
// phase's molar volume and enthalpy from the face (u = h - p v). PS is T at a given p and S (the HY-4 HEM throat,
// h(p_t, s_1) and ρ_t; REL: subcritical only, p_t = p_2). PH is parked (REL plan-rc47: HX-6 adds its duty with no
// flash). Newton in (ln p, T); the face's validity events pass through; a non-converged solve raises
// `uv-not-converged`. The tolerances have no cited source (CDR, Unresolved decisions 4): the caller passes them.
// Per phase at (p, T): the split's composition gives the runtime molar mass M (ions included); gas v = Z R T / p,
// oil v from the face's molar volume, aqueous v = M / ρ (the runtime route, `#phase-properties-at-runtime`); molar
// h = h(J/kg) · M, molar s likewise.
import type { PropertyFace } from './face.ts'
import { molarMassesAtPin } from './molar-mass.ts'
import { splitPhases, type PhaseSplit } from './node-split.ts'
import type { TablePhase } from './table-reader.ts'
import { presenceOf } from './freezing.ts'
import { inVolume, ValidityEvent } from './validity.ts'

/** Newton settings of a UV or PH solve; no default (absent is absent). `tolerance` is on the scaled residuals
 * (|V_sum − V|/V and |U_sum − U|/(N_total · R · T)). */
export interface FlashSettings { readonly tolerance: number; readonly maxIterations: number }

/** One phase of a solved state, per mole of that phase. */
export interface PhaseAtState {
  readonly phase: TablePhase
  readonly moles: number
  readonly molarMass_kg_per_mol: number
  readonly molarVolume_m3_per_mol: number
  readonly molarEnthalpy_J_per_mol: number
  readonly massDensity_kg_per_m3: number
}

/** The algebraic state of an inventory at (N, U, V): what every F2 law reads of a volume. */
export interface FlashState {
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly split: PhaseSplit
  /** Phases present in the split, in split order. */
  readonly phases: ReadonlyArray<PhaseAtState>
  /** V^g / V (OE-13 alpha^g; E-7, E-13 read it). */
  readonly gasVolumeFraction: number
  readonly iterations: number
}

interface Evaluated { readonly split: PhaseSplit; readonly phases: ReadonlyArray<PhaseAtState>; readonly V: number; readonly H: number; readonly S: number }

let molarMass: Float64Array | undefined
/** The phases of N at (p, T) on the face; entropy only when `entropy` (the D-31 guard runs on the fields read). */
const evaluate = (face: PropertyFace, N: Float64Array, p: number, T: number, entropy: boolean): Evaluated => {
  const M = (molarMass ??= molarMassesAtPin())
  const split = splitPhases(N, face.ksetAt(p, T))
  let V = 0, H = 0, S = 0
  const phases: PhaseAtState[] = []
  split.phases.forEach((phase, j) => {
    const x = split.moles[j]!
    const moles = x.reduce((sum, n) => sum + n, 0)
    if (!(split.amounts[j]! > 0 && moles > 0)) return
    const Mj = x.reduce((sum, n, i) => sum + n * M[i]!, 0) / moles
    let v = 0, h = 0
    try {
      v = phase === 'gas' ? face.propertyAt('gas', 'compressibility_fraction', p, T) * face.gasConstant_J_per_mol_K * T / p
        : phase === 'oil' ? face.propertyAt('oil', 'molarVolume_m3_per_mol', p, T) : Mj / face.propertyAt('aqueous', 'density_kg_per_m3', p, T)
      h = face.propertyAt(phase, 'enthalpy_J_per_kg', p, T) * Mj
    } catch (e) { throw presence(e, phase, split.amounts[j]! / total(N), p, T) }
    V += moles * v; H += moles * h
    if (entropy) S += moles * face.propertyAt(phase, 'entropy_J_per_kg_K', p, T) * Mj
    phases.push({ phase, moles, molarMass_kg_per_mol: Mj, molarVolume_m3_per_mol: v, molarEnthalpy_J_per_mol: h, massDensity_kg_per_m3: Mj / v })
  })
  return { split, phases, V, H, S }
}

/** A phase the split gives where no table corner carries it (D2-23, W2-27): its D-8 class by the CR-33 keys, reported
 * as the validity event `presence-mismatch`; the phase is never kept on a stand-in nor dropped. */
const presence = (e: unknown, phase: string, beta: number, p: number, T: number): unknown =>
  e instanceof ValidityEvent && e.reasonId === 'presence-mismatch' ? new ValidityEvent('presence-mismatch', `${e.detail}; the split gives ${phase} β ${beta} at (${p} Pa, ${T} K), D-8 ${presenceOf(beta)} (op01-property-method#presencePresentBeta_mol_per_mol, #presenceAbsentBeta_mol_per_mol; W2-27, D2-23)`, e.volumeId) : e
const fdStep = Math.sqrt(Number.EPSILON)
const maxLnPStep = 0.5 // xbuild:literal Newton step limit in ln p (numerical safeguard across cell kinks), not a plant value
const maxTStep = 20 // xbuild:literal Newton step limit in T, K (numerical safeguard across cell kinks), not a plant value
const state = (e: Evaluated, p: number, T: number, V_m3: number | undefined, iterations: number): FlashState => {
  const gas = e.phases.find(phase => phase.phase === 'gas')
  const volume = V_m3 ?? e.V
  return { pressure_Pa: p, temperature_K: T, split: e.split, phases: e.phases, gasVolumeFraction: gas === undefined ? 0 : (gas.moles * gas.molarVolume_m3_per_mol) / volume, iterations }
}
const total = (N: Float64Array): number => N.reduce((sum, n) => sum + n, 0)
const fail = (what: string, settings: FlashSettings, detail: string): never => {
  throw new ValidityEvent('uv-not-converged', `${what} did not reach ${settings.tolerance} in ${settings.maxIterations} iterations (${detail})`)
}

/** (p, T) and the split for component moles N (mol), internal energy U (J) in rigid volume V (m3). */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const solveUV = (face: PropertyFace, N_mol: Float64Array, U_J: number, V_m3: number, guess: { readonly pressure_Pa: number; readonly temperature_K: number }, settings: FlashSettings): FlashState => inVolume(face.volumeId, () => {
  const n = total(N_mol)
  if (!(n > 0 && V_m3 > 0)) throw new Error(`unsupported: UV solve on ${face.volumeId} with ${n} mol in ${V_m3} m3`)
  const R = face.gasConstant_J_per_mol_K
  const residual = (x: number, T: number): { r: [number, number]; e: Evaluated } => {
    const p = Math.exp(x)
    const e = evaluate(face, N_mol, p, T, false)
    return { r: [(e.V - V_m3) / V_m3, (e.H - p * e.V - U_J) / (n * R * T)], e }
  }
  const norm = (r: readonly [number, number]) => Math.max(Math.abs(r[0]), Math.abs(r[1]))
  let x = Math.log(guess.pressure_Pa), T = guess.temperature_K
  let now = residual(x, T)
  for (let k = 0; k <= settings.maxIterations; k++) {
    const size = norm(now.r)
    if (size <= settings.tolerance) return state(now.e, Math.exp(x), T, V_m3, k)
    if (k === settings.maxIterations) break
    const hx = fdStep * Math.max(1, Math.abs(x)), hT = fdStep * T
    const [a, b] = [residual(x + hx, T).r, residual(x, T + hT).r]
    const J = [[(a[0] - now.r[0]) / hx, (b[0] - now.r[0]) / hT], [(a[1] - now.r[1]) / hx, (b[1] - now.r[1]) / hT]] as const
    const det = J[0][0] * J[1][1] - J[0][1] * J[1][0]
    if (!(Math.abs(det) > 0)) fail(`UV solve on ${face.volumeId}`, settings, 'singular Jacobian')
    let dx = -(now.r[0] * J[1][1] - now.r[1] * J[0][1]) / det
    let dT = -(now.r[1] * J[0][0] - now.r[0] * J[1][0]) / det
    const limit = Math.min(1, maxLnPStep / Math.abs(dx), maxTStep / Math.abs(dT))
    dx *= limit; dT *= limit
    // Backtrack on the residual's max norm: halve until it decreases (kinks between cells or phase sets).
    let step = 1
    let next = residual(x + dx, T + dT)
    while (norm(next.r) >= size && step > fdStep) { step /= 2; next = residual(x + step * dx, T + step * dT) }
    x += step * dx; T += step * dT; now = next
  }
  return fail(`UV solve on ${face.volumeId}`, settings, `residuals ${now.r.join(', ')} at (${Math.exp(x)} Pa, ${T} K)`)
})

/** T and the split for component moles N at pressure p and entropy S (J/K); the volume is free. Entropy from the face
 * (D-31 guard on s). A non-converged solve raises `uv-not-converged`. */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const solvePS = (face: PropertyFace, N_mol: Float64Array, S_J_per_K: number, pressure_Pa: number, guessTemperature_K: number, settings: FlashSettings): FlashState => inVolume(face.volumeId, () => {
  const n = total(N_mol)
  if (!(n > 0)) throw new Error(`unsupported: PS solve on ${face.volumeId} with ${n} mol`)
  const scale = n * face.gasConstant_J_per_mol_K
  const residual = (T: number) => {
    const e = evaluate(face, N_mol, pressure_Pa, T, true)
    return { r: (e.S - S_J_per_K) / scale, e }
  }
  let T = guessTemperature_K
  let now = residual(T)
  for (let k = 0; k <= settings.maxIterations; k++) {
    if (Math.abs(now.r) <= settings.tolerance) return state(now.e, pressure_Pa, T, undefined, k)
    if (k === settings.maxIterations) break
    const hT = fdStep * T
    const slope = (residual(T + hT).r - now.r) / hT
    if (!(slope > 0)) fail(`PS solve on ${face.volumeId}`, settings, `dS/dT ${slope}`)
    let dT = -now.r / slope
    dT *= Math.min(1, maxTStep / Math.abs(dT))
    let step = 1
    let next = residual(T + dT)
    while (Math.abs(next.r) >= Math.abs(now.r) && step > fdStep) { step /= 2; next = residual(T + step * dT) }
    T += step * dT; now = next
  }
  return fail(`PS solve on ${face.volumeId}`, settings, `residual ${now.r} at ${T} K`)
})

/** H (J) and S (J/K) of N at (p, T) on the face: the start state of an inventory and the HEM throat's s_1. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const stateAtPT = (face: PropertyFace, N_mol: Float64Array, pressure_Pa: number, temperature_K: number, entropy: boolean): FlashState & { readonly H_J: number; readonly V_m3: number; readonly S_J_per_K: number } =>
  inVolume(face.volumeId, () => {
    const e = evaluate(face, N_mol, pressure_Pa, temperature_K, entropy)
    return { ...state(e, pressure_Pa, temperature_K, undefined, 0), H_J: e.H, V_m3: e.V, S_J_per_K: e.S }
  })
