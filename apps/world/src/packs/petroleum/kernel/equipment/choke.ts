// Carl-Gustaf production chokes (FA, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2). Equal-percentage
// characteristic, R from the block. Flow: the IEC 60534 gas form at gas mass fraction >= 0.8 (gamma has no source in
// the S2 table, W2-05: the gas form raises `unsupported` until plan-RC-47 names one or CR-36 does); otherwise HY-4
// HEM with the OA Q24 cap, built only if a case state needs it (REL). Travel: a full-stroke rate limit; the
// positioner lag is cut (REL). No state other than the travel h.
import type { FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'

/** Which flow form a point used; recorded per point (receipt diagnostics). */
export type ChokeRegime = 'iec-gas' | 'hy4-hem' | 'shut'

export interface Choke {
  readonly tag: string
  readonly characteristic: 'equal-percentage'
  readonly rangeability: number
  readonly flowCoefficientMax_m2: number
  readonly strokeTime_s: number
}

/** The choke of `tag` from `op01-cg-trees-chokes#valves[service=choke]`. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
export const chokeOf = (tag: string): Choke => unsupported('case-RC-47 (choke)', `chokeOf(${tag})`)

/** Mass flow through the choke, kg/s, from the upstream mixture at the wellhead to the downstream pressure. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
export const chokeFlow = (choke: Choke, travel_fraction: number, upstream: FlashState, downstream_Pa: number): { readonly massFlow_kg_per_s: number; readonly regime: ChokeRegime } =>
  unsupported('case-RC-47 (choke)', `chokeFlow(${choke.tag}, ${travel_fraction}, ${upstream.pressure_Pa}, ${downstream_Pa})`)

/** dh/dt toward the demand at the full-stroke rate limit; 0 at a stop it is driven into (E-2). */
// spec: systems/wells/trees-and-chokes.md#dynamics-of-interest
export const chokeTravelDerivative = (choke: Choke, demand_fraction: number, travel_fraction: number): number =>
  unsupported('case-RC-47 (choke)', `chokeTravelDerivative(${choke.tag}, ${demand_fraction}, ${travel_fraction})`)
