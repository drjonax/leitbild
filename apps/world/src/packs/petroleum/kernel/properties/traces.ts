// The lower limit of the phase split (NUM; RC-14 row 11, lead and OA 26 Dec 2026, words in petroKB rows-trial.md, not on
// a page yet). A substance whose share of the volume's moles is below `limit` in size, whatever its sign, is left out of
// the split; it stays in the balance, all of it, sign included, with the phase that holds most moles (node-split.ts).
// Na+ and Cl- are not in the split and stay in the water phase; salt below the limit, both ions together, goes with the
// largest phase where the volume has no water phase, and above it stops the run (owner, 28 Dec 2026). In a time integration the substances are chosen at the
// start of each step and held through it (`decideTraces`); one whose share ends above `again` takes the step again with
// it in (`bringBack`); an accepted share below −limit is not rounding: the run stops with an event (`assertAmounts`).
// Where no step holds a choice (F0 streams, start guesses), the split chooses by the feed it is given.
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { ValidityEvent } from './validity.ts'

const ruledLimit = 1e-14 // xbuild:literal judged (rows-trial.md row 11, NUM): share of the volume's moles, mol/mol
const againFactor = 10 // xbuild:literal judged (rows-trial.md row 11, NUM): a left-out share that ends above 10 limits (1e-13) repeats the step
/** The largest test step of a substance column, as a share of its own content (rows-trial.md row 11, NUM; judged). */
const ownContentStep = 0.1 // xbuild:literal judged (rows-trial.md row 11, NUM): Jacobian test step over the substance's own content

let limit = ruledLimit
/** The rule in force: every split of the run reads this one pair. */
// spec: model/phase-properties.md#online-phase-split
export const traceRule = (): { readonly limit: number; readonly again: number } => ({ limit, again: againFactor * limit })
/** The sensitivity runs' limit (1e-15, 1e-13); a case run sets it once before its field is built. */
// spec: model/phase-properties.md#online-phase-split
export const setTraceLimit = (value: number): void => {
  if (!(value > 0 && value < Math.sqrt(Number.EPSILON))) throw new Error(`unsupported: a trace limit of ${value}`)
  limit = value
}

/** One inventory's component moles in the integrated state: y[at .. at + nc). `key` is its layout, which holds the choice. */
export interface SubstanceSlice { readonly key: object; readonly volumeId: string; readonly at: number; readonly nc: number }
/** 1 at a substance left out of the split; the ions' entries are never set. */
export type LeftOut = Uint8Array

let ionIndices: ReadonlySet<number> | undefined
const ionSet = (): ReadonlySet<number> => (ionIndices ??= new Set((op01FluidBasis.get('components') as ReadonlyArray<string>).flatMap((name, i) => (name === 'Na+' || name === 'Cl-' ? [i] : []))))
const held = new WeakMap<object, LeftOut>()
/** The substances the current step leaves out in an inventory (undefined before its first step). */
// spec: model/phase-properties.md#online-phase-split
export const leftOutOf = (key: object): LeftOut | undefined => held.get(key)
const total = (y: Float64Array, s: SubstanceSlice): number => { let n = 0; for (let i = 0; i < s.nc; i++) n += y[s.at + i]!; return n }

/** A run's choice per inventory, to save and to put back (saved states, testing only). */
export const saveTraces = (slices: ReadonlyArray<SubstanceSlice>): ReadonlyArray<LeftOut | undefined> => slices.map(s => held.get(s.key))
export const loadTraces = (slices: ReadonlyArray<SubstanceSlice>, saved: ReadonlyArray<LeftOut | undefined>): void => slices.forEach((s, k) => { const out = saved[k]; if (out === undefined) held.delete(s.key); else held.set(s.key, out) })

/** Whether the feed's salt, both ions together, is below the limit: then it needs no water phase to carry it. */
// spec: model/phase-properties.md#online-phase-split
export const saltIsTrace = (feed: Float64Array, ions: ReadonlyArray<number>): boolean => {
  let salt = 0
  for (let k = 0; k < ions.length; k++) salt += Math.abs(feed[ions[k]!]!)
  return salt < limit * sumOf(feed)
}
const sumOf = (feed: Float64Array): number => { let sum = 0; for (let i = 0; i < feed.length; i++) sum += feed[i]!; return sum }
/** The substances of `feed` that the split leaves out; of the ions a negative amount, and all of a trace of salt. */
// spec: model/phase-properties.md#online-phase-split
export const tracesIn = (feed: Float64Array, ions: ReadonlyArray<number>, leftOut: LeftOut | undefined): number[] => {
  const bar = leftOut === undefined ? limit * sumOf(feed) : 0
  const out: number[] = [], salt = saltIsTrace(feed, ions)
  for (let i = 0; i < feed.length; i++) {
    const n = feed[i]!
    if (n === 0) continue
    const small = leftOut === undefined ? n < bar : leftOut[i] === 1
    if (n < 0 || (small !== salt && ions.includes(i) ? salt : small)) out.push(i)
  }
  return out
}
/** Puts them back into the split of the rest, sign included: with the phase that holds most moles, an ion with the
 * water phase where there is one (a negative ion where it holds more than that takes). */
// spec: model/phase-properties.md#online-phase-split
export const countWithLargest = (split: { readonly phases: ReadonlyArray<string>; readonly moles: ReadonlyArray<Float64Array>; readonly amounts: Float64Array }, feed: Float64Array, out: ReadonlyArray<number>, ions: ReadonlyArray<number>): void => {
  if (out.length === 0) return
  const most = split.amounts.reduce((best, n, j) => (n > split.amounts[best]! ? j : best), 0), water = split.phases.indexOf('aqueous')
  for (const i of out) {
    const j = ions.includes(i) && water >= 0 && split.amounts[water]! > Math.max(0, -feed[i]!) ? water : most
    split.moles[j]![i]! += feed[i]!; split.amounts[j]! += feed[i]!
  }
}

/** Chooses at y which substances take part in each inventory's split; whether any choice changed. The array of an
 * unchanged choice is kept, so a flash memo compares it by identity. */
// spec: model/phase-properties.md#online-phase-split
export const decideTraces = (slices: ReadonlyArray<SubstanceSlice>, y: Float64Array): boolean => {
  let changed = false
  for (const s of slices) {
    const n = total(y, s), out = new Uint8Array(s.nc), before = held.get(s.key)
    for (let i = 0; i < s.nc; i++) if (!ionSet().has(i) && Math.abs(y[s.at + i]!) < limit * n) out[i] = 1
    if (before !== undefined && before.every((v, i) => v === out[i])) continue
    held.set(s.key, out)
    changed = true
  }
  return changed
}
/** A step's end y: every left-out substance whose share is above `again` is let in; how many. */
// spec: model/phase-properties.md#online-phase-split
export const bringBack = (slices: ReadonlyArray<SubstanceSlice>, y: Float64Array): number => {
  let count = 0
  for (const s of slices) {
    const out = held.get(s.key), bar = againFactor * limit * total(y, s)
    if (out === undefined) continue
    const grown = [...out.keys()].filter(i => out[i] === 1 && Math.abs(y[s.at + i]!) > bar)
    if (grown.length === 0) continue
    const next = Uint8Array.from(out)
    for (const i of grown) next[i] = 0
    held.set(s.key, next)
    count += grown.length
  }
  return count
}
/** An accepted state: a share below −limit is no rounding error, and stops the run. */
// spec: model/phase-properties.md#online-phase-split
export const assertAmounts = (slices: ReadonlyArray<SubstanceSlice>, y: Float64Array): void => {
  for (const s of slices) {
    const n = total(y, s)
    for (let i = 0; i < s.nc; i++) if (y[s.at + i]! < -limit * n) throw new ValidityEvent('negative-amount', `component ${i} holds ${y[s.at + i]} mol of ${n}, a share below −${limit}`, s.volumeId)
  }
}
/** The test step of each state's column at y: a substance in the split takes at most `ownContentStep` of its own content
 * (at least the content at the limit, so that a step exists where it runs out inside the time step), upwards; every other
 * column, a left-out substance's included (it has no derivative through the split), keeps `base`. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const substanceSteps = (slices: ReadonlyArray<SubstanceSlice>, y: Float64Array, base: (j: number) => number): ((j: number) => number) => {
  const cap = new Map<number, number>()
  for (const s of slices) {
    const n = total(y, s), out = held.get(s.key)
    for (let i = 0; i < s.nc; i++) if (out?.[i] !== 1) cap.set(s.at + i, ownContentStep * Math.max(Math.abs(y[s.at + i]!), limit * n))
  }
  return j => Math.min(base(j), cap.get(j) ?? Number.POSITIVE_INFINITY)
}

/** What a run left out: per substance, the accepted steps times volumes in which a non-zero amount of it was left out,
 * and its largest share there (in size, its sign kept). */
export interface LeftOutRecord {
  readonly limit: number
  readonly again: number
  /** Steps taken again because a left-out substance ended above `again`. */
  readonly repeatedSteps: number
  readonly substances: ReadonlyArray<{ readonly component: string; readonly count: number; readonly largestShare: number }>
}
// spec: model/phase-properties.md#online-phase-split
export const createLeftOutLog = () => {
  const seen = new Map<number, { count: number; largestShare: number }>()
  let repeated = 0
  return {
    repeat: (): void => { repeated++ },
    /** `dry`: the volumes whose split holds no water phase; only there is salt with another phase. */
    add: (slices: ReadonlyArray<SubstanceSlice>, y: Float64Array, dry: ReadonlySet<string> = new Set()): void => {
      for (const s of slices) {
        const out = held.get(s.key), n = total(y, s)
        if (out === undefined) continue
        for (let i = 0; i < s.nc; i++) {
          if (!(out[i] === 1 || (ionSet().has(i) && dry.has(s.volumeId))) || y[s.at + i] === 0) continue
          const share = y[s.at + i]! / n, r = seen.get(i) ?? seen.set(i, { count: 0, largestShare: 0 }).get(i)!
          r.count++
          if (Math.abs(share) > Math.abs(r.largestShare)) r.largestShare = share
        }
      }
    },
    report: (): LeftOutRecord => ({ ...traceRule(), repeatedSteps: repeated, substances: [...seen].sort(([a], [b]) => a - b).map(([i, r]) => ({ component: String(op01FluidBasis.get('components')[i]), ...r })) }),
  }
}
/** The records of consecutive advances as one. */
// spec: model/phase-properties.md#online-phase-split
export const mergeLeftOut = (a: LeftOutRecord, b: LeftOutRecord): LeftOutRecord => {
  const all = new Map(a.substances.map(s => [s.component, s]))
  for (const s of b.substances) { const p = all.get(s.component); all.set(s.component, p === undefined ? s : { component: s.component, count: p.count + s.count, largestShare: Math.abs(s.largestShare) > Math.abs(p.largestShare) ? s.largestShare : p.largestShare }) }
  return { limit: a.limit, again: a.again, repeatedSteps: a.repeatedSteps + b.repeatedSteps, substances: [...all.values()] }
}
