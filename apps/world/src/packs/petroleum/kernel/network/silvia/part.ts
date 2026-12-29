// The interface of a Silvia part: what it is joined by (connections), what it is read and moved by (tags), and what is
// saved of it (saved values). The parts around it and the logic use nothing else, so that a more detailed part can take
// a simple one's place. Pressures and flows meet here: a pipe, valve or pump is inside the part that `sets` its
// connection's flow, from the two nozzles it joins. Every flow is in kg/s, positive from `from` to `to`.
import { quantityOf } from '../variables.ts'

/** A pressure or level that isn't the saved one after loading: another version of the part finds another from the same mass. */
export interface LoadJump { readonly partId: string; readonly variableId: string; readonly unit: string; readonly saved: number; readonly loaded: number }
const sameNumber = 1e-9 // xbuild:literal numerical: above the rounding of a value found again from its masses, relative

/** A value that only a more detailed part has. It is said, never replaced by a number. */
export const notCalculated = 'not calculated'
export type Calculated<T> = T | typeof notCalculated

export const phases = ['gas', 'oil', 'water'] as const
export type Phase = typeof phases[number]
export type PhaseValues<T = number> = Readonly<Record<Phase, T>>

/** A stream between two parts. `sets`: the end whose part computes the flow (a valve's part, or a pump's downstream). */
export interface StreamConnection { readonly id: string; readonly from: string; readonly to: string; readonly sets: 'from' | 'to' }
/** What a part holds at a connection: the pressure and what a draw there takes (mass fractions; gas alone where the
 * layer has run empty). `density_kg_per_m3`: of the draw. */
export interface Nozzle {
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly draw: PhaseValues
  readonly density_kg_per_m3: number
  readonly moleFraction_mol_per_mol: Calculated<ReadonlyArray<number>>
}
/** What flows in a connection, kg/s per phase, as it leaves the giving side. The receiving part splits it anew. */
export interface Stream {
  readonly flow_kg_per_s: PhaseValues
  readonly temperature_K: number
  readonly moleFraction_mol_per_mol: Calculated<ReadonlyArray<number>>
}
export type Nozzles = Readonly<Record<string, Nozzle>>
export type Streams = Readonly<Record<string, Stream>>

/** A saved value: a tag of the read port (`oilMass.20VA001`, `pressure.20VA001`), its unit, and the value. A part saves
 * what every method can state: mass per phase, pressure, temperature, level, speed, valve position. */
export interface SavedValue { readonly variableId: string; readonly unit: string; readonly value: Calculated<number> }

export interface SilviaPart {
  readonly partId: string
  readonly connections: ReadonlyArray<StreamConnection>
  readonly tags: {
    /** Signals it reads, all through the read port: valve travels, running pumps. */
    readonly reads: ReadonlyArray<string>
    /** Variables it gives. */
    readonly gives: ReadonlyArray<string>
    /** Those it gives as `not calculated`: saved so, and refused when read as a number. */
    readonly notCalculated: ReadonlyArray<string>
  }
  /** Its variables whose sum is the mass it holds, kg: what the mass balance adds up. */
  readonly massTags: ReadonlyArray<string>
  /** Its slice of the platform's state. Only the part knows what stands in it. */
  readonly size: number
  readonly state: () => Float64Array
  readonly setState: (y: Float64Array) => void
  /** What it holds at each of its connections, from its own state. */
  readonly nozzles: (y: Float64Array) => Nozzles
  /** The flows of the connections it sets. `read`: the signals of `tags.reads`. */
  readonly streams: (nozzles: Nozzles, read: (tag: string) => number) => Streams
  /** `y`: its slice, the one the streams were found from. */
  readonly derivative: (streams: Streams, dy: Float64Array, y: Float64Array) => void
  readonly value: (y: Float64Array, tag: string) => number
  /** Every tag of `gives` and `notCalculated`; `load` takes what any part of the same id saved. */
  readonly save: () => ReadonlyArray<SavedValue>
  readonly load: (saved: ReadonlyArray<SavedValue>) => void
}

/** A saved value by its tag, in its unit; a missing one, or one that was not calculated, is refused by name. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const savedNumber = (saved: ReadonlyArray<SavedValue>, variableId: string): number => {
  const found = saved.find(item => item.variableId === variableId)
  if (found === undefined) throw new Error(`unsupported: the saved state lacks ${variableId}`)
  if (found.unit !== quantityOf(variableId).unit) throw new Error(`unsupported: ${variableId} is saved in ${found.unit}, not ${quantityOf(variableId).unit}`)
  if (found.value === notCalculated) throw new Error(`unsupported: ${variableId} is saved as not calculated`)
  return found.value
}

/** What a part saves by its tags: each given value from `value`, the others as not calculated. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const savedValues = (tags: SilviaPart['tags'], value: (tag: string) => number): ReadonlyArray<SavedValue> => [
  ...tags.gives.map((tag): SavedValue => ({ variableId: tag, unit: quantityOf(tag).unit, value: value(tag) })),
  ...tags.notCalculated.map((tag): SavedValue => ({ variableId: tag, unit: quantityOf(tag).unit, value: notCalculated })),
]

/** The parts joined: one state, one derivative, one read port. */
export interface JoinedParts {
  readonly size: number
  readonly state: () => Float64Array
  readonly setState: (y: Float64Array) => void
  readonly derivative: (y: Float64Array, dy: Float64Array) => void
  readonly has: (tag: string) => boolean
  readonly read: (tag: string) => number
  /** The streams at the state held. */
  readonly streams: () => Streams
  /** All mass in the parts, kg, boundaries' received less given included: constant to rounding. */
  readonly mass_kg: () => number
  readonly save: () => Readonly<Record<string, ReadonlyArray<SavedValue>>>
  /** The masses decide, so a part of another version may stand at another pressure or level than the saved: each such jump
   * goes to `log`, and none is refused for its size. */
  readonly load: (saved: Readonly<Record<string, ReadonlyArray<SavedValue>>>, log: (jump: LoadJump) => void) => void
}

const once = (names: ReadonlyArray<string>, what: string): void => {
  const twice = names.find((name, k) => names.indexOf(name) !== k)
  if (twice !== undefined) throw new Error(`unsupported: two parts have the ${what} ${twice}`)
}

/** Joins parts by their connections. Refused: a connection only one part has or the two describe differently, a tag two
 * parts give, a signal that neither a part nor `signal` gives. `signal`: valve travels and running pumps, held for the step. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const joinParts = (parts: ReadonlyArray<SilviaPart>, signal: { readonly has: (tag: string) => boolean; readonly read: (tag: string) => number }): JoinedParts => {
  once(parts.map(part => part.partId), 'id')
  once(parts.flatMap(part => part.tags.gives), 'tag')
  const giver = new Map(parts.flatMap(part => part.tags.gives.map(tag => [tag, part] as const)))
  for (const part of parts) {
    for (const tag of [...part.tags.gives, ...part.tags.notCalculated]) quantityOf(tag)
    for (const tag of part.tags.reads) if (!signal.has(tag)) throw new Error(`unsupported: ${part.partId} reads ${tag}, which nothing gives`)
    for (const c of part.connections) {
      const other = parts.filter(p => p !== part && p.connections.some(d => d.id === c.id && d.from === c.from && d.to === c.to && d.sets === c.sets))
      const both = [part, ...other].map(p => p.partId).sort().join()
      if (other.length !== 1 || both !== [c.from, c.to].sort().join()) throw new Error(`unsupported: the connection ${c.id} of ${part.partId} (${c.from} to ${c.to}) is not matched by exactly one other part`)
    }
  }
  const offsets: number[] = []
  const size = parts.reduce((at, part) => (offsets.push(at), at + part.size), 0)
  const slice = (y: Float64Array, k: number) => y.subarray(offsets[k]!, offsets[k]! + parts[k]!.size)
  const flows = (y: Float64Array): Streams => {
    const nozzles: Record<string, Nozzles> = {}
    parts.forEach((part, k) => { nozzles[part.partId] = part.nozzles(slice(y, k)) })
    const streams: Record<string, Stream> = {}
    for (const part of parts) {
      const ends: Record<string, Nozzle> = {}
      for (const c of part.connections) if (c[c.sets] === part.partId) { ends[`${c.id}.from`] = nozzles[c.from]![c.id]!; ends[`${c.id}.to`] = nozzles[c.to]![c.id]! }
      Object.assign(streams, part.streams(ends, signal.read))
    }
    return streams
  }
  const state = () => { const y = new Float64Array(size); parts.forEach((part, k) => slice(y, k).set(part.state())); return y }
  const read = (tag: string) => {
    const part = giver.get(tag)
    if (part === undefined) throw new Error(parts.some(p => p.tags.notCalculated.includes(tag)) ? `unsupported: ${tag} is not calculated by this part` : `no variable ${tag} in these parts`)
    return part.value(part.state(), tag)
  }
  return {
    size, state, read, has: tag => giver.has(tag),
    setState: y => parts.forEach((part, k) => part.setState(slice(y, k))),
    derivative: (y, dy) => { const streams = flows(y); parts.forEach((part, k) => part.derivative(streams, slice(dy, k), slice(y, k))) },
    streams: () => flows(state()),
    mass_kg: () => parts.reduce((sum, part) => sum + part.massTags.reduce((n, tag) => n + read(tag), 0), 0),
    save: () => Object.fromEntries(parts.map(part => [part.partId, part.save()])),
    load: (saved, log) => {
      for (const part of parts) {
        const own = saved[part.partId]
        if (own === undefined) throw new Error(`unsupported: the saved state lacks the part ${part.partId}`)
        part.load(own)
        for (const { variableId, unit, value } of own) {
          const { quantity } = quantityOf(variableId)
          if (value === notCalculated || !part.tags.gives.includes(variableId) || (quantity !== 'pressure' && quantity !== 'level')) continue
          const loaded = part.value(part.state(), variableId)
          if (!(Math.abs(loaded - value) <= sameNumber * Math.max(Math.abs(loaded), Math.abs(value)))) log({ partId: part.partId, variableId, unit, saved: value, loaded })
        }
      }
    },
  }
}
