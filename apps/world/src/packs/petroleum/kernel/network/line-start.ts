// The line's steady start (NUM, init-f2 row; CDR Initialisation: the runtime solves the line's distributed state from
// its end states). A start is steady only if every face, under the face law as implemented (equipment/line.ts
// faceFlux with the HY-7 drift table and the upwind cell state), carries the throughput's component and enthalpy
// flow, and its momentum is at rest. The face flux is set by its upwind cell (gas, convective liquid) with the
// downstream cell's liquid in the drift term, so the solve marches backward from the arrival end: given cell k + 1,
// cell k's moles, ln p, T and face k's W solve
//   face k component flux = throughput (each component present),  face k enthalpy flux = H_k,
//   cell k fills its volume,  dW_k/dt = 0,
// with H_k = the arrival link's enthalpy flow + the OE-16 losses of the cells downstream of face k. The arrival end
// cell is drawn by its link in situ (OE-15), so at steady state it holds the throughput composition (no-slip fill).
// Its (p, T) are shot so that the departure link from the manifold passes the throughput rate and the manifold's
// enthalpy flow closes cell 1's energy. No HY-7 call of its own: the face law is inverted, not re-derived.
import { factorDense, isDomainRefusal, solveDense } from './integrator-f2.ts'
import { cellHeatLoss, endLinkFlow, faceFlux, faceMomentumDerivative, type EndLink, type LineGeometry } from '../equipment/line.ts'
import { bracketedRoot, type DriftTable } from '../equipment/drift.ts'
import type { PropertyFace } from '../properties/face.ts'
import { stateAtPT, unlogged, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { unsupported } from '../unsupported.ts'

export interface LineStartInput {
  readonly geometry: LineGeometry
  readonly drift: DriftTable
  readonly lineFace: PropertyFace
  readonly fromFace: PropertyFace
  readonly departureLink: EndLink
  /** The manifold's start state and the throughput (mol/s per component, kg/s). */
  readonly manifold: FlashState
  readonly throughput_mol_per_s: Float64Array
  readonly W_kg_per_s: number
  /** Per cell (p, T): the first guess (the plan's Init row: linear between the departure and arrival states). */
  readonly guess: ReadonlyArray<{ readonly pressure_Pa: number; readonly temperature_K: number }>
  /** The integrator's row scales: N rows, U rows, W rows. */
  readonly scales: { readonly inflow_mol_per_s: number; readonly heatCapacity_W_per_K: number; readonly face_kg_per_s2: number }
  readonly flash: FlashSettings
}
export type CellStart = { readonly N: Float64Array; readonly state: ReturnType<typeof stateAtPT> }
export interface LineStart { readonly cells: ReadonlyArray<CellStart>; readonly faces: Float64Array; readonly shots: number; readonly worstCell_scaled: number }

/** Scaled tolerance of the start as a whole (numerical): every dN/dt, dU/dt, dW/dt row of the start state meets it.
 * The alternating passes settle near 2e-8 scaled (their floor at rf1), so the start is taken a decade above. */
const lineStartTolerance = 1e-7 // xbuild:literal numerical: start tolerance (scaled rows)
/** Scaled tolerance of each cell solve and each cell's energy root (numerical). */
const cellTolerance = 1e-10 // xbuild:literal numerical: cell-solve tolerance (scaled rows)
const cellIterations = 40 // xbuild:literal numerical: Newton cap per cell solve
const shotIterations = 300 // xbuild:literal numerical: cap on the backward/forward passes
const dampingFloor = 2 ** -20 // xbuild:literal numerical: damping floor of the cell solve
/** D2-33: an FD probe that leaves a law's domain is taken on the other side (a backward difference). */
const probe = <T>(at: (h: number) => T, h: number): { readonly h: number; readonly f: T } => {
  try { return { h, f: at(h) } } catch (e) { if (!isDomainRefusal(e)) throw e; return { h: -h, f: at(-h) } }
}

/** SD-02 (D2-70): the refusal of a face that cannot close because an active component of the throughput is held only
 * by D-8-absent phases of the cell's state (e.g. an ion whose aqueous phase is D-8 absent): the reported split, which
 * every face draws, carries none of it. Read only after a solve has failed; it changes no value. */
const absentOnly = (moles: Float64Array, state: FlashState, active: ReadonlyArray<number>): number | undefined =>
  active.find(i => moles[i]! > 0 && !(state.split.moles.reduce((s, m) => s + m[i]!, 0) > 0))
const refuseAbsentOnly = (where: string, i: number): never =>
  unsupported('a later case (an active component carried only by a D-8-absent phase; D2-70)', `${where}: component ${i} of the throughput is held only by a D-8-absent phase, which no face draws (D2-70), so the face cannot carry it`)

/** Damped Newton with a forward-difference Jacobian on F(u) (max-norm backtracking; a trial with a non-positive mole
 * count, or outside a law's domain (D2-33), is a failed trial; with every trial failed the last refusal is raised).
 * `cause`, read only on failure, names a refusal more specific than non-convergence (SD-02). */
const newton = (F: (u: Float64Array) => Float64Array, u0: Float64Array, step: (u: Float64Array, i: number) => number, positive: (u: Float64Array) => boolean, cap: number, what: string, cause: (u: Float64Array) => void = () => {}): { readonly u: Float64Array; readonly size: number } => {
  let u = Float64Array.from(u0), r = F(u)
  const norm = (v: Float64Array) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
  for (let k = 0; k < cap; k++) {
    const size = norm(r)
    if (size <= cellTolerance) return { u, size }
    const m = u.length, A = new Float64Array(m * m)
    for (let j = 0; j < m; j++) { const { h, f: rj } = probe(hh => { const up = Float64Array.from(u); up[j]! += hh; return F(up) }, step(u, j)); for (let i = 0; i < m; i++) A[i * m + j] = (rj[i]! - r[i]!) / h }
    const d = Float64Array.from(r, v => -v)
    solveDense(A, factorDense(A, m), d)
    let lambda = 1, done = false, refused: Error | undefined
    for (; lambda >= dampingFloor; lambda /= 2) {
      const trial = Float64Array.from(u, (v, i) => v + lambda * d[i]!)
      if (!positive(trial)) continue
      try { const rt = F(trial); refused = undefined; if (norm(rt) < size) { u = trial; r = rt; done = true; break } } catch (e) { if (!isDomainRefusal(e)) throw e; refused = e }
    }
    if (!done && refused !== undefined) throw refused
    if (!done) cause(u)
    if (!done) return unsupported('init-f2 (line start)', `${what}: no decrease below scaled residual ${size} (the face law does not carry the throughput here)`)
  }
  return { u, size: norm(r) }
}

/** The steady start of the line (see the header). Energy is solved forward (cell by cell from the manifold: the OE-16
 * loss decays forward and would grow without bound backward), components, volume and momentum backward, alternating to
 * a fixed point; the arrival pressure is set so the departure link passes the throughput. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const consistentLineStart = (input: LineStartInput): LineStart => {
  const { geometry, drift, lineFace, scales, throughput_mol_per_s: n, W_kg_per_s: W } = input
  const N = geometry.cells.length, nc = n.length
  const active = [...n.keys()].filter(i => n[i]! > 0)
  const total = n.reduce((s, v) => s + v, 0)
  const at = (moles: Float64Array, p: number, T: number) => stateAtPT(lineFace, moles, p, T, false)
  const fill = (k: number, p: number, T: number): CellStart => { const unit = at(n, p, T), V = geometry.cells[k]!.volume_m3, moles = Float64Array.from(n, v => (v * V) / unit.V_m3); return { N: moles, state: at(moles, p, T) } }
  const cells: CellStart[] = input.guess.map((g, k) => fill(k, g.pressure_Pa, g.temperature_K))
  const faces = new Float64Array(N - 1).fill(W)
  let pN = input.guess[N - 1]!.pressure_Pa
  const flux = (k: number, a: FlashState, b: FlashState, w: number) => faceFlux(geometry.faces[k]!, geometry, a, b, w, drift)
  const link = (p0: number) => endLinkFlow(input.departureLink, { state: input.manifold, face: input.fromFace }, { pressure_Pa: p0 } as FlashState, 1, input.flash).flow
  const moles = (f: { component_mol_per_s: Float64Array }) => f.component_mol_per_s.reduce((s, v) => s + v, 0)
  // Backward: cell k's moles, ln p and face k's W at its current T, given cell k + 1.
  const backward = () => {
    cells[N - 1] = fill(N - 1, pN, cells[N - 1]!.state.temperature_K) // the arrival end cell: the throughput composition
    for (let k = N - 2; k >= 0; k--) {
      const b = cells[k + 1]!.state, V = geometry.cells[k]!.volume_m3, T = cells[k]!.state.temperature_K, face = geometry.faces[k]!
      const unpack = (u: Float64Array) => { const m = new Float64Array(nc); active.forEach((i, j) => { m[i] = u[j]! }); return { m, p: Math.exp(u[active.length]!), w: u[active.length + 1]! } }
      const F = (u: Float64Array): Float64Array => {
        const { m, p, w } = unpack(u), a = at(m, p, T), f = flux(k, a, b, w), r = new Float64Array(active.length + 2)
        active.forEach((i, j) => { r[j] = (f.gas.component_mol_per_s[i]! + f.liquid.component_mol_per_s[i]! - n[i]!) / scales.inflow_mol_per_s })
        r[active.length] = (a.V_m3 - V) / V
        r[active.length + 1] = faceMomentumDerivative(face, geometry, a, b, w, drift) / scales.face_kg_per_s2
        return r
      }
      const floor = total * 1e-6 * V / cells[k]!.state.V_m3 // xbuild:literal numerical: FD floor 1e-6 of the cell's moles
      const step = (u: Float64Array, j: number) => Math.sqrt(Number.EPSILON) * (j < active.length ? Math.max(u[j]!, floor) : Math.max(Math.abs(u[j]!), 1))
      const u0 = Float64Array.from([...active.map(i => cells[k]!.N[i]!), Math.log(cells[k]!.state.pressure_Pa), faces[k]!])
      const cause = (u: Float64Array) => { // SD-02: read only when the cell solve has failed
        const { m, p } = unpack(u), where = `cell ${k + 1} of ${geometry.itemId}`
        let a: FlashState | undefined
        try { a = unlogged(() => at(m, p, T)) } catch { return }
        const i = absentOnly(m, a, active)
        if (i !== undefined) refuseAbsentOnly(where, i)
      }
      const { m, p, w } = unpack(newton(F, u0, step, u => active.every((_, j) => u[j]! > 0), cellIterations, `cell ${k + 1} of ${geometry.itemId}`, cause).u)
      cells[k] = { N: m, state: at(m, p, T) }
      faces[k] = w
    }
  }
  // Forward: cell k's T with H_in − H_out(T) − Q_k(T) = 0 at its moles and p; the arrival cell's outflow is its link's
  // in-situ draw of the throughput rate W.
  const forward = () => {
    let Hin = link(cells[0]!.state.pressure_Pa).enthalpy_W
    for (let k = 0; k < N; k++) {
      const { N: m } = cells[k]!, p = cells[k]!.state.pressure_Pa, mass = m.reduce((s, v, i) => s + v * molar[i]!, 0)
      const out = (T: number) => { const a = at(m, p, T); return k < N - 1 ? (f => f.gas.enthalpy_W + f.liquid.enthalpy_W)(flux(k, a, cells[k + 1]!.state, faces[k]!)) : (a.H_J / mass) * W }
      const r = (T: number) => (Hin - out(T) - cellHeatLoss(geometry, geometry.cells[k]!, T)) / scales.heatCapacity_W_per_K
      const T0 = cells[k]!.state.temperature_K
      let T = T0, rT = r(T)
      for (let i = 0; i < cellIterations && Math.abs(rT) > cellTolerance; i++) {
        const d = probe(hh => r(T + hh), Math.sqrt(Number.EPSILON) * T), step = -rT / ((d.f - rT) / d.h)
        // D2-33: a trial T outside a law's domain (e.g. aqueous freezing) is backtracked.
        for (let lambda = 1; ; lambda /= 2) {
          try { rT = r(T + lambda * step); T += lambda * step; break } catch (e) { if (!isDomainRefusal(e) || lambda <= dampingFloor) throw e }
        }
      }
      if (!(Math.abs(rT) <= cellTolerance)) return unsupported('init-f2 (line start)', `cell ${k + 1}: no temperature closes its energy (scaled ${rT})`)
      cells[k] = { N: m, state: at(m, p, T) }
      Hin = out(T)
    }
  }
  const molar = molarMassesAtPin()
  // The whole residual (every face's components and momentum, every cell's volume, the departure link's rate).
  const worst = (): number => {
    let size = Math.abs(moles(link(cells[0]!.state.pressure_Pa)) - total) / scales.inflow_mol_per_s
    for (let k = 0; k < N; k++) size = Math.max(size, Math.abs(cells[k]!.state.V_m3 / geometry.cells[k]!.volume_m3 - 1))
    // Every cell's energy with its neighbours as they now stand.
    let Hin = link(cells[0]!.state.pressure_Pa).enthalpy_W
    for (let k = 0; k < N; k++) {
      const s = cells[k]!.state, mass = cells[k]!.N.reduce((t, v, i) => t + v * molar[i]!, 0)
      const out = k < N - 1 ? (f => f.gas.enthalpy_W + f.liquid.enthalpy_W)(flux(k, s, cells[k + 1]!.state, faces[k]!)) : (s.H_J / mass) * W
      size = Math.max(size, Math.abs(Hin - out - cellHeatLoss(geometry, geometry.cells[k]!, s.temperature_K)) / scales.heatCapacity_W_per_K)
      Hin = out
    }
    for (let k = 0; k < N - 1; k++) {
      const f = flux(k, cells[k]!.state, cells[k + 1]!.state, faces[k]!)
      for (const i of active) size = Math.max(size, Math.abs(f.gas.component_mol_per_s[i]! + f.liquid.component_mol_per_s[i]! - n[i]!) / scales.inflow_mol_per_s)
      size = Math.max(size, Math.abs(faceMomentumDerivative(geometry.faces[k]!, geometry, cells[k]!.state, cells[k + 1]!.state, faces[k]!, drift)) / scales.face_kg_per_s2)
    }
    return size
  }
  // p₁* from the link law alone: the drop that passes the throughput (bracket doubling from 2^-20 of p_m).
  const pm = input.manifold.pressure_Pa
  let x = 2 ** -20 // xbuild:literal numerical: first trial drop ratio
  while (moles(link(pm * (1 - x))) < total) { x *= 2; if (x >= 1) return unsupported('init-f2 (line start)', 'the open departure link passes less than the throughput at any drop') }
  const p1 = bracketedRoot(p => moles(link(p)) - total, pm * (1 - x / 2), pm * (1 - x), 1e-14 * pm) ?? unsupported('init-f2 (line start)', 'no departure-link drop passes the throughput') // xbuild:literal numerical: drop tolerance (relative)
  pN += p1 - input.guess[0]!.pressure_Pa
  let shots = 0, size = Infinity
  for (; shots < shotIterations; shots++) {
    // The departure link passes the throughput at cell 1's pressure p₁*: shift the arrival pressure by p₁* − p₁ (a
    // backward march carries an arrival shift to cell 1 nearly one to one) until cell 1 sits at p₁*.
    for (let i = 0; ; i++) {
      backward()
      const miss = p1 - cells[0]!.state.pressure_Pa
      pN += miss
      if (Math.abs(miss) <= 1e-12 * p1) break // xbuild:literal numerical: p₁ tolerance (relative)
      if (i === shotIterations) return unsupported('init-f2 (line start)', `cell 1 did not reach the departure link's pressure ${p1} Pa (miss ${miss} Pa)`)
    }
    forward()
    size = worst()
    if (size <= lineStartTolerance) break
  }
  if (!(size <= lineStartTolerance)) {
    for (let k = 0; k < N - 1; k++) { const i = absentOnly(cells[k]!.N, cells[k]!.state, active); if (i !== undefined) refuseAbsentOnly(`cell ${k + 1} of ${geometry.itemId}`, i) } // SD-02
    return unsupported('init-f2 (line start)', `the start did not settle in ${shotIterations} passes (worst scaled ${size})`)
  }
  return { cells, faces, shots: shots + 1, worstCell_scaled: size }
}

/** The start whose arrival meets the 20HV5001 pressure target (the start guess's half of init's opening row): the
 * manifold pressure is shot by secant from `manifold_Pa`, the manifold at each pressure from `manifoldAt` (its caller:
 * isenthalpic from the wellhead), each start from the caller's guess shifted by the manifold's change. Every start is
 * `consistentLineStart`; the shot ends when the arrival misses the target by at most the start tolerance (relative). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const lineStartAtArrival = (input: Omit<LineStartInput, 'manifold'>, target: { readonly arrival_Pa: number; readonly manifold_Pa: number; readonly manifoldAt: (pressure_Pa: number) => FlashState }): LineStart & { readonly manifold: FlashState } => {
  const at = (pm: number, guess: LineStartInput['guess']) => {
    const manifold = target.manifoldAt(pm), start = consistentLineStart({ ...input, manifold, guess })
    return { pm, manifold, start, miss: (start.cells.at(-1)!.state.pressure_Pa - target.arrival_Pa) / target.arrival_Pa }
  }
  const shifted = (pm: number) => input.guess.map(g => ({ pressure_Pa: g.pressure_Pa + pm - target.manifold_Pa, temperature_K: g.temperature_K }))
  let a = at(target.manifold_Pa, input.guess)
  let b = Math.abs(a.miss) <= lineStartTolerance ? a : at(a.pm - a.miss * target.arrival_Pa, shifted(a.pm - a.miss * target.arrival_Pa))
  for (let i = 0; Math.abs(b.miss) > lineStartTolerance; i++) {
    if (i === shotIterations) return unsupported('init-f2 (line start)', `no manifold pressure brings the arrival to ${target.arrival_Pa} Pa (miss ${b.miss}, relative)`)
    const pm = b.pm - (b.miss * (b.pm - a.pm)) / (b.miss - a.miss)
    ;[a, b] = [b, at(pm, shifted(pm))]
  }
  return { ...b.start, manifold: b.manifold }
}
