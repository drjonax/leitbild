// The UV and PS solves on a property face (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). OE-03:
// for a conserved (N, U) in a fixed V, find (p, T) such that the online split's phases fill V and hold U, with each
// phase's molar volume and enthalpy from the face (u = h - p v). PS is T at a given p and S (the HY-4 HEM throat,
// h(p_t, s_1) and ρ_t; REL: subcritical only, p_t = p_2). PH is parked (REL plan-rc47: HX-6 adds its duty with no
// flash). Newton in (ln p, T); the face's validity events pass through; a non-converged solve raises
// `uv-not-converged`. The tolerances have no cited source (CDR, Unresolved decisions 4): the caller passes them.
// Per phase at (p, T): the split's composition gives the runtime molar mass M (ions included); gas v = Z R T / p,
// oil v from the face's molar volume, aqueous v = M / ρ (the runtime route, `#phase-properties-at-runtime`); molar
// h = h(J/kg) · M, molar s likewise. D2-70: every phase holding moles counts in V, U and S, a D-8-absent one included;
// D-8 decides only which phases are reported and which a vessel draws (FlashState.split and .phases hold the reported
// ones); a line cell donates every phase that holds moles (FlashState.held, D2-71).
import type { PropertyFace } from './face.ts'
import { molarMassesAtPin } from './molar-mass.ts'
import { splitPhases, type PhaseSplit } from './node-split.ts'
import type { TablePhase } from './table-reader.ts'
import { presenceOf } from './freezing.ts'
import { holdWarnings, inVolume, replayWarnings, ValidityEvent, type ValidityWarning } from './validity.ts'
import { logMismatch, logState, recordPresenceMismatches, replayPresenceMismatches, type LoggedState, type PresenceMismatch } from './presence-log.ts'
export { collectPresenceMismatches, createDroppedCount, createPresenceLog, createStateLog, recordPresenceMismatches, replayPresenceMismatches, unlogged, type LoggedState, type LoggedStateEntry, type PresenceMismatch } from './presence-log.ts'
import type { LeftOut } from './traces.ts'
import { unsupported } from '../unsupported.ts'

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
  /** The reported split (D2-70): a D-8-absent phase is left out, and its moles, which count in V and U, stay in the
   * inventory, drawn by no vessel outlet (a line cell donates them: `held`, D2-71). */
  readonly split: PhaseSplit
  /** Phases present in the split, in split order. */
  readonly phases: ReadonlyArray<PhaseAtState>
  /** V^g / V (OE-13 alpha^g; E-7, E-13 read it), V the inventory's whole volume, D-8-absent phases included (D2-70). */
  readonly gasVolumeFraction: number
  readonly iterations: number
  /** The held split (D2-71, D2-72): every phase of the split that holds moles, a D-8-absent one included, at the
   * properties D2-70 evaluates (the phases V, U and S sum). Read only where a line cell donates (its face fluxes and a
   * line end link it feeds); reporting, the presence count, the log and vessel draws read `split` and `phases`. */
  readonly held: HeldPhases
  /** The substances the time step leaves out of this volume's split (traces.ts): what is drawn from it is split by the
   * same choice (a link's HEM throat). */
  readonly leftOut?: LeftOut | undefined
}

/** Every phase of the online split, D-8 class aside: `split` is the whole split (Σ moles = N), `phases` those of its
 * phases that hold moles, in split order. */
export interface HeldPhases { readonly split: PhaseSplit; readonly phases: ReadonlyArray<PhaseAtState> }

/** N at one (p, T): the whole split, which of its phases are D-8 absent, the reported phases, those that hold moles, and
 * the sums. What a solved state reports beside them is formed once per solve (`state`). */
interface Evaluated { readonly split: PhaseSplit; readonly absent: ReadonlyArray<boolean>; readonly phases: ReadonlyArray<PhaseAtState>; readonly held: ReadonlyArray<PhaseAtState>; readonly V: number; readonly H: number; readonly S: number; /** Met by this split; a solve's trials meet others. */ readonly warnings: ReadonlyArray<ValidityWarning> }

let seededDrop: { readonly volumeId: string; readonly phase: TablePhase } | undefined
/** The seeded fault of the dropped-phase count (testing only): the phase of one volume is left out of its balance, as a
 * defect would; no argument takes the fault away. */
// spec: model/computational-design-review.md#run-validity
export const seedDroppedPhase = (fault?: { readonly volumeId: string; readonly phase: TablePhase }): void => { seededDrop = fault }

let molarMass: Float64Array | undefined
/** The phases of N at (p, T) on the face; entropy only when `entropy` (the D-31 guard runs on the fields read). D2-70:
 * V, H and S sum every phase of the split that holds moles, a D-8-absent one included (its own moles and composition,
 * read on the same route as any phase; ions it alone carries stay in it). D-8 decides only presence (amends D2-27; page
 * *Phase properties at runtime* item 6): an absent phase is not reported, no vessel outlet draws it (a line cell's donation
 * carries it: `held`, D2-71), and where the table holds it present at a corner of the cell the state is logged as a
 * mismatch, never raised. No phase leaves the split, so K is never re-based. */
const evaluate = (face: PropertyFace, N: Float64Array, p: number, T: number, entropy: boolean, leftOut?: LeftOut): Evaluated => {
  const M = (molarMass ??= molarMassesAtPin())
  const { value: split, warnings } = holdWarnings(() => splitPhases(N, face.ksetAt(p, T), leftOut)), n = total(N), phases = split.phases.length
  const absent: boolean[] = []
  let any = false
  for (let j = 0; j < phases; j++) { const amount = split.amounts[j]!, out = amount > 0 && presenceOf(amount / n) === 'absent'; absent.push(out); if (out) any = true }
  if (any) {
    const { corners } = face.presenceAt(p, T)
    split.phases.forEach((phase, j) => { if (absent[j] && corners[phase].includes('present')) logMismatch(face, phase, 'absent', split.amounts[j]! / n, p, T) })
  }
  let V = 0, H = 0, S = 0
  const reported: PhaseAtState[] = [], held: PhaseAtState[] = []
  for (let j = 0; j < phases; j++) {
    const phase = split.phases[j]!, x = split.moles[j]!
    let moles = 0, mass = 0
    for (let i = 0; i < x.length; i++) { moles += x[i]!; mass += x[i]! * M[i]! }
    if (!(split.amounts[j]! > 0 && moles > 0)) continue
    const Mj = mass / moles
    let v = 0, h = 0
    try {
      v = phase === 'gas' ? face.propertyAt('gas', 'compressibility_fraction', p, T) * face.gasConstant_J_per_mol_K * T / p
        : phase === 'oil' ? face.propertyAt('oil', 'molarVolume_m3_per_mol', p, T) : Mj / face.propertyAt('aqueous', 'density_kg_per_m3', p, T)
      h = face.propertyAt(phase, 'enthalpy_J_per_kg', p, T) * Mj
    } catch (e) { throw presence(e, face, phase, split.amounts[j]! / n, p, T) }
    const at: PhaseAtState = { phase, moles, molarMass_kg_per_mol: Mj, molarVolume_m3_per_mol: v, molarEnthalpy_J_per_mol: h, massDensity_kg_per_m3: Mj / v }
    if (!absent[j]) reported.push(at)
    if (seededDrop !== undefined && seededDrop.phase === phase && seededDrop.volumeId === face.volumeId) continue
    V += moles * v; H += moles * h
    if (entropy) S += moles * face.propertyAt(phase, 'entropy_J_per_kg_K', p, T) * Mj
    held.push(at)
  }
  return { split, absent, phases: reported, held, V, H, S, warnings }
}

/** A present- or boundary-class phase that no table corner carries for properties: the validity event
 * `presence-mismatch` (D2-27); a present-class one is also logged as a mismatch. */
const presence = (e: unknown, face: PropertyFace, phase: TablePhase, beta: number, p: number, T: number): unknown => {
  if (!(e instanceof ValidityEvent && e.reasonId === 'presence-mismatch')) return e
  const d8 = presenceOf(beta)
  if (d8 === 'present') logMismatch(face, phase, 'present', beta, p, T)
  return new ValidityEvent('presence-mismatch', `${e.detail}; the split gives ${phase} β ${beta} at (${p} Pa, ${T} K), D-8 ${d8} (op01-property-method#presencePresentBeta_mol_per_mol, #presenceAbsentBeta_mol_per_mol; D2-27)`, e.volumeId)
}
const fdStep = Math.sqrt(Number.EPSILON)
/** Newton steps taken inside the tolerance until the residual stops falling (numerical setting). */
const polishSteps = 3 // xbuild:literal numerical: polish steps at round-off
/** A Newton correction at or below this (relative, in p and T) is round-off: the polish ends (NUM-01). */
const roundOff = 4 * Number.EPSILON // xbuild:literal numerical: round-off correction, 4 ulps
/** At the residual's noise floor (no full step reduces it) a correction at or below this is still taken (NUM-01). */
const floorStep = 64 * Number.EPSILON // xbuild:literal numerical: correction taken at the residual's noise floor, 64 ulps
const maxLnPStep = 0.5 // xbuild:literal Newton step limit in ln p (numerical safeguard across cell kinks), not a plant value
const maxTStep = 20 // xbuild:literal Newton step limit in T, K (numerical safeguard across cell kinks), not a plant value
const state = (face: PropertyFace, N: Float64Array, e: Evaluated, p: number, T: number, V_m3: number | undefined, iterations: number, leftOut?: LeftOut): FlashState => {
  const n = total(N)
  replayWarnings(e.warnings)
  // SR-00: an empty stream (ΣN = 0, an F0 outlet with no moles) has no state to re-flash: nothing is logged.
  // The trace gives β per K-set phase, a D-8-absent one flagged `removed` (D-8 absent, kept in the balances: D2-70;
  // D2-39's logged split).
  const { split, absent } = e, kept: number[] = [], trace: Array<LoggedState['split'][number]> = []
  for (let j = 0; j < split.phases.length; j++) {
    const phase = split.phases[j]!, beta = split.amounts[j]! / n
    trace.push(absent[j] ? { phase, beta, removed: true } : { phase, beta })
    if (!absent[j]) kept.push(j)
  }
  // Run validity: what the split gave (the trace) against the terms the sums took, not against the routine's own skips.
  const dropped = trace.filter(x => x.beta > 0 && !e.held.some(q => q.phase === x.phase && q.moles > 0)).map(x => x.phase)
  if (n > 0) logState({ ...(dropped.length === 0 ? {} : { dropped }), volumeId: face.volumeId, familyId: face.familyId, pressure_Pa: p, temperature_K: T, moleFraction_mol_per_mol: Array.from(N, v => v / n), split: trace })
  const gas = e.phases.find(phase => phase.phase === 'gas')
  const volume = V_m3 ?? e.V
  const reported: PhaseSplit = { phases: kept.map(j => split.phases[j]!), amounts: Float64Array.from(kept, j => split.amounts[j]!), moles: kept.map(j => split.moles[j]!), iterations: split.iterations }
  return { pressure_Pa: p, temperature_K: T, split: reported, phases: e.phases, gasVolumeFraction: gas === undefined ? 0 : (gas.moles * gas.molarVolume_m3_per_mol) / volume, iterations, held: { split, phases: e.held }, ...(leftOut === undefined ? {} : { leftOut }) }
}
const total = (N: Float64Array): number => { let sum = 0; for (let i = 0; i < N.length; i++) sum += N[i]!; return sum }
const fail = (what: string, settings: FlashSettings, detail: string): never => {
  throw new ValidityEvent('uv-not-converged', `${what} did not reach ${settings.tolerance} in ${settings.maxIterations} iterations (${detail})`)
}

/** perf-props (D2-36): a solve is a pure function of (face, N, U or S, V or p, guess, settings): the face reads only the
 * table, and the presence log is replayed (`recordPresenceMismatches`). Where every input is bit-identical (Object.is
 * per value) to a solve kept for the face, its state is returned unchanged, so f at a state that has not moved (the
 * step's predictor at steady state, the scan's evaluation of the accepted state) re-uses its flashes. Per face, keyed by
 * the energy argument; cleared when it holds `memoEntries` (numerical setting). */
type Memo = { readonly N: Float64Array; readonly a: number; readonly b: number; readonly p: number; readonly T: number; readonly tolerance: number; readonly maxIterations: number; readonly leftOut: LeftOut | undefined; readonly state: FlashState; readonly mismatches: ReadonlyArray<PresenceMismatch>; readonly states: ReadonlyArray<LoggedState>; readonly warnings: ReadonlyArray<ValidityWarning> }
const memoEntries = 4096 // xbuild:literal numerical: flash memo keys per face and kind before it is cleared
const memoGuesses = 4 // xbuild:literal numerical: solves kept per key (a guess cycling at round-off between a few (p, T))
const memos = new WeakMap<PropertyFace, { readonly uv: Map<number, Memo[]>; readonly ps: Map<number, Memo[]> }>()
const memoOf = (face: PropertyFace) => memos.get(face) ?? (memos.set(face, { uv: new Map(), ps: new Map() }), memos.get(face)!)
const memoised = (table: Map<number, Memo[]>, N: Float64Array, a: number, b: number, p: number, T: number, settings: FlashSettings, leftOut: LeftOut | undefined, solve: () => FlashState): FlashState => {
  const kept = table.get(a)
  const hit = kept?.find(m => Object.is(m.a, a) && Object.is(m.b, b) && Object.is(m.p, p) && Object.is(m.T, T) && m.tolerance === settings.tolerance && m.maxIterations === settings.maxIterations && m.leftOut === leftOut && m.N.length === N.length && m.N.every((v, i) => Object.is(v, N[i])))
  if (hit !== undefined) {
    replayPresenceMismatches(hit.mismatches, hit.states)
    replayWarnings(hit.warnings)
    return hit.state
  }
  const { value: { value, mismatches, states }, warnings } = holdWarnings(() => recordPresenceMismatches(solve))
  replayWarnings(warnings)
  if (kept === undefined && table.size >= memoEntries) table.clear()
  const entry = { N: Float64Array.from(N), a, b, p, T, tolerance: settings.tolerance, maxIterations: settings.maxIterations, leftOut, state: value, mismatches, states, warnings }
  table.set(a, [entry, ...(table.get(a) ?? []).slice(0, memoGuesses - 1)])
  return value
}

/** (p, T) and the split for component moles N (mol), internal energy U (J) in rigid volume V (m3). */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const solveUV = (face: PropertyFace, N_mol: Float64Array, U_J: number, V_m3: number, guess: { readonly pressure_Pa: number; readonly temperature_K: number }, settings: FlashSettings, leftOut?: LeftOut): FlashState =>
  memoised(memoOf(face).uv, N_mol, U_J, V_m3, guess.pressure_Pa, guess.temperature_K, settings, leftOut, () => solveUVFresh(face, N_mol, U_J, V_m3, guess, settings, leftOut))
const solveUVFresh = (face: PropertyFace, N_mol: Float64Array, U_J: number, V_m3: number, guess: { readonly pressure_Pa: number; readonly temperature_K: number }, settings: FlashSettings, leftOut: LeftOut | undefined): FlashState => inVolume(face.volumeId, () => {
  const n = total(N_mol)
  if (!(n > 0 && V_m3 > 0)) unsupported('a later case (empty inventory)', `the UV solve on ${face.volumeId} with ${n} mol in ${V_m3} m3`)
  const R = face.gasConstant_J_per_mol_K
  const residual = (p: number, T: number): { r: [number, number]; e: Evaluated } => {
    const e = evaluate(face, N_mol, p, T, false, leftOut)
    return { r: [(e.V - V_m3) / V_m3, (e.H - p * e.V - U_J) / (n * R * T)], e }
  }
  const norm = (r: readonly [number, number]) => Math.max(Math.abs(r[0]), Math.abs(r[1]))
  // Newton in (ln p, T), p carried as itself (p ← p e^dx): an endpoint held as ln p is quantised to one ulp of ln p,
  // 8 to 16 ulps of p (NUM-01).
  let p = guess.pressure_Pa, T = guess.temperature_K
  let now = residual(p, T)
  let polished = 0
  for (let k = 0; k <= settings.maxIterations; k++) {
    const size = norm(now.r)
    if (size <= settings.tolerance && (polished++ === polishSteps || k === settings.maxIterations)) return state(face, N_mol, now.e, p, T, V_m3, k, leftOut)
    if (k === settings.maxIterations) break
    // Inside the tolerance the solve polishes to round-off, so (p, T) does not depend on the start guess (the guess is
    // the previous evaluation's; a guess-dependent answer makes f history-dependent, NUM-01). The step is solved on the
    // forward-difference Jacobian, then, where that full step does not reduce the residual (a table grid line inside the
    // difference stencil), on the backward one; a step below round-off in both p and T ends the polish.
    const newton = (sign: 1 | -1) => {
      const pp = p * Math.exp(sign * fdStep), hx = Math.log(pp / p), hT = sign * fdStep * T
      const [a, b] = [residual(pp, T).r, residual(p, T + hT).r]
      const J = [[(a[0] - now.r[0]) / hx, (b[0] - now.r[0]) / hT], [(a[1] - now.r[1]) / hx, (b[1] - now.r[1]) / hT]] as const
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0]
      if (!(Math.abs(det) > 0)) fail(`UV solve on ${face.volumeId}`, settings, 'singular Jacobian')
      const dx = -(now.r[0] * J[1][1] - now.r[1] * J[0][1]) / det, dT = -(now.r[1] * J[0][0] - now.r[0] * J[1][0]) / det
      const limit = Math.min(1, maxLnPStep / Math.abs(dx), maxTStep / Math.abs(dT))
      return { dx: dx * limit, dT: dT * limit }
    }
    let { dx, dT } = newton(1)
    if (size <= settings.tolerance && Math.abs(dx) <= roundOff && Math.abs(dT) <= roundOff * T) { p *= Math.exp(dx); T += dT; return state(face, N_mol, residual(p, T).e, p, T, V_m3, k + 1, leftOut) } // the last correction, taken
    let next = residual(p * Math.exp(dx), T + dT)
    if (size <= settings.tolerance && !(norm(next.r) < size)) {
      ({ dx, dT } = newton(-1))
      next = residual(p * Math.exp(dx), T + dT)
      // Neither full step reduces it: the residual is at its round-off (halving to √ε cost ~27 of ~30 evaluations per
      // solve; D2-32, fix-steady-rc47).
      if (!(norm(next.r) < size)) {
        if (Math.abs(dx) <= floorStep && Math.abs(dT) <= floorStep * T) { p *= Math.exp(dx); T += dT; return state(face, N_mol, next.e, p, T, V_m3, k + 1, leftOut) }
        return state(face, N_mol, now.e, p, T, V_m3, k, leftOut)
      }
    }
    // Backtrack on the residual's max norm: halve until it decreases (kinks between cells or phase sets).
    let step = 1
    while (norm(next.r) >= size && step > fdStep) { step /= 2; next = residual(p * Math.exp(step * dx), T + step * dT) }
    p *= Math.exp(step * dx); T += step * dT; now = next
  }
  return fail(`UV solve on ${face.volumeId}`, settings, `residuals ${now.r.join(', ')} at (${p} Pa, ${T} K)`)
})

/** T and the split for component moles N at pressure p and entropy S (J/K); the volume is free. Entropy from the face
 * (D-31 guard on s). A non-converged solve raises `uv-not-converged`. */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const solvePS = (face: PropertyFace, N_mol: Float64Array, S_J_per_K: number, pressure_Pa: number, guessTemperature_K: number, settings: FlashSettings, leftOut?: LeftOut): FlashState =>
  memoised(memoOf(face).ps, N_mol, S_J_per_K, pressure_Pa, pressure_Pa, guessTemperature_K, settings, leftOut, () => solvePSFresh(face, N_mol, S_J_per_K, pressure_Pa, guessTemperature_K, settings, leftOut))
const solvePSFresh = (face: PropertyFace, N_mol: Float64Array, S_J_per_K: number, pressure_Pa: number, guessTemperature_K: number, settings: FlashSettings, leftOut: LeftOut | undefined): FlashState => inVolume(face.volumeId, () => {
  const n = total(N_mol)
  if (!(n > 0)) unsupported('a later case (empty inventory)', `the PS solve on ${face.volumeId} with ${n} mol`)
  const scale = n * face.gasConstant_J_per_mol_K
  const residual = (T: number) => {
    const e = evaluate(face, N_mol, pressure_Pa, T, true, leftOut)
    return { r: (e.S - S_J_per_K) / scale, e }
  }
  let T = guessTemperature_K
  let now = residual(T), polished = 0
  for (let k = 0; k <= settings.maxIterations; k++) {
    const size = Math.abs(now.r)
    if (size <= settings.tolerance && (polished++ === polishSteps || k === settings.maxIterations)) return state(face, N_mol, now.e, pressure_Pa, T, undefined, k, leftOut)
    if (k === settings.maxIterations) break
    const newton = (sign: 1 | -1) => { // the polish rule of solveUV (NUM-01)
      const hT = sign * fdStep * T
      const slope = (residual(T + hT).r - now.r) / hT
      if (!(slope > 0)) fail(`PS solve on ${face.volumeId}`, settings, `dS/dT ${slope}`)
      const dT = -now.r / slope
      return dT * Math.min(1, maxTStep / Math.abs(dT))
    }
    let dT = newton(1)
    if (size <= settings.tolerance && Math.abs(dT) <= roundOff * T) { T += dT; return state(face, N_mol, residual(T).e, pressure_Pa, T, undefined, k + 1, leftOut) }
    let next = residual(T + dT)
    if (size <= settings.tolerance && !(Math.abs(next.r) < size)) {
      dT = newton(-1)
      next = residual(T + dT)
      if (!(Math.abs(next.r) < size)) {
        if (Math.abs(dT) <= floorStep * T) { T += dT; return state(face, N_mol, next.e, pressure_Pa, T, undefined, k + 1, leftOut) }
        return state(face, N_mol, now.e, pressure_Pa, T, undefined, k, leftOut)
      }
    }
    let step = 1
    while (Math.abs(next.r) >= size && step > fdStep) { step /= 2; next = residual(T + step * dT) }
    T += step * dT; now = next
  }
  return fail(`PS solve on ${face.volumeId}`, settings, `residual ${now.r} at ${T} K`)
})

/** H (J) and S (J/K) of N at (p, T) on the face: the start state of an inventory and the HEM throat's s_1. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const stateAtPT = (face: PropertyFace, N_mol: Float64Array, pressure_Pa: number, temperature_K: number, entropy: boolean): FlashState & { readonly H_J: number; readonly V_m3: number; readonly S_J_per_K: number } =>
  inVolume(face.volumeId, () => {
    const e = evaluate(face, N_mol, pressure_Pa, temperature_K, entropy)
    return { ...state(face, N_mol, e, pressure_Pa, temperature_K, undefined, 0), H_J: e.H, V_m3: e.V, S_J_per_K: e.S }
  })
