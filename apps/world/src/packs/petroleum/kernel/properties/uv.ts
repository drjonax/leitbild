// The UV and PS solves on a property face (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). OE-03:
// for a conserved (N, U) in a fixed V, find (p, T) such that the online split's phases fill V and hold U, with each
// phase's molar volume and enthalpy from the face (u = h - p v). PS is T at a given p and S (the HY-4 HEM throat,
// h(p_t, s_1) and ρ_t; REL: subcritical only, p_t = p_2). PH is parked (REL plan-rc47: HX-6 adds its duty with no
// flash). Newton in (ln p, T); the face's validity events pass through; a non-converged solve raises
// `uv-not-converged`. The tolerances have no cited source (CDR, Unresolved decisions 4): the caller passes them.
import type { PropertyFace } from './face.ts'
import type { PhaseSplit } from './node-split.ts'
import type { TablePhase } from './table-reader.ts'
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
  readonly split: PhaseSplit
  /** Phases present in the split, in split order. */
  readonly phases: ReadonlyArray<PhaseAtState>
  /** V^g / V (OE-13 alpha^g; E-7, E-13 read it). */
  readonly gasVolumeFraction: number
  readonly iterations: number
}

/** (p, T) and the split for component moles N (mol), internal energy U (J) in rigid volume V (m3). */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const solveUV = (face: PropertyFace, N_mol: Float64Array, U_J: number, V_m3: number, guess: { readonly pressure_Pa: number; readonly temperature_K: number }, settings: FlashSettings): FlashState =>
  unsupported('case-RC-47 (uv)', `solveUV on ${face.volumeId} (N ${N_mol.length}, U ${U_J}, V ${V_m3}, guess ${guess.pressure_Pa} Pa, ${settings.maxIterations} iterations)`)

/** T and the split for component moles N at pressure p and entropy S (J/K); the volume is free. Entropy from the face
 * (D-31 guard on s). A non-converged solve raises `uv-not-converged`. */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const solvePS = (face: PropertyFace, N_mol: Float64Array, S_J_per_K: number, pressure_Pa: number, guessTemperature_K: number, settings: FlashSettings): FlashState =>
  unsupported('case-RC-47 (uv)', `solvePS on ${face.volumeId} (N ${N_mol.length}, S ${S_J_per_K}, p ${pressure_Pa}, guess ${guessTemperature_K} K, ${settings.maxIterations} iterations)`)

