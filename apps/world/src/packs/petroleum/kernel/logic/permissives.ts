// The open permissives of the hub inlet (op01-icss-s5#interlocks, kind `permissive`): what must be seen before the
// operator's command to open 20XV5003, 20XV5004 or 20XV5007, or to open the inlet choke 20HV5001 past its minimum
// travel, is passed on. Tested at each command on indications; no latch, no reset, and closing is never held back.
import { op01IcssS5 } from '../../blocks/op01-icss-s5.ts'
import { op01CeS6b } from '../../blocks/op01-ce-s6b.ts'
import { op01CMultiphasePipeline } from '../../blocks/op01-c-multiphase-pipeline.ts'
import { op01SFlareS5 } from '../../blocks/op01-s-flare-s5.ts'
import { op01SHubInletS4 } from '../../blocks/op01-s-hub-inlet-s4.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { one } from '../../blocks/reader.ts'
import { unsupported } from '../unsupported.ts'

type Row = Readonly<Record<string, unknown>>
interface Term { readonly tagId?: string; readonly operator?: string; readonly value?: string; readonly band?: string; readonly not?: Term }
/** What a term reads: a value, or a status as 0 or 1; undefined where the reading isn't good (the term is then false). */
export type PermissiveRead = (tagId: string) => number | undefined

const blocks: Readonly<Record<string, { readonly get: (key: never) => unknown }>> = { 'op01-s-hub-inlet-s4': op01SHubInletS4, 'op01-signals-s2': op01SignalsS2, 'op01-c-multiphase-pipeline': op01CMultiphasePipeline }
/** A limit `<fence>#<key>` or `<fence>#<array>[<field>=<value>].<key>`. The run's point stands for `{runPointId}`, or rf1
 * where that point has no such value (the rule of the interlock's row). */
const limitOf = (ref: string, pointId: string): number => {
  const m = /^([a-z0-9-]+)#(\w+)(?:\[(\w+)=([^\]]+)\]\.(\w+))?$/.exec(ref) ?? unsupported('a contract change', `the permissive limit ${ref}`)
  const [, fence, key, field, match, leaf] = m, at = blocks[fence!]?.get(key as never)
  const value = field === undefined ? at : (at as ReadonlyArray<Row> | undefined)?.find(r => r[field] === match!.replace('{runPointId}', pointId))?.[leaf!]
  if (typeof value === 'number') return value
  return match === '{runPointId}' && pointId !== 'rf1' ? limitOf(ref, 'rf1') : unsupported('a contract change', `the permissive limit ${ref}`)
}
const holds = (term: Term, read: PermissiveRead, pointId: string): boolean => {
  if (term.not !== undefined) return read(term.not.tagId!) !== undefined && !holds(term.not, read, pointId)
  const value = read(term.tagId!)
  if (value === undefined) return false
  if (term.operator === '==') return value === 1
  const limit = limitOf(term.value!, pointId), band = term.band === undefined ? 0 : limitOf(term.band, pointId)
  return term.operator === '<=' ? value <= limit + band : value >= limit - band
}
const rowOf = (interlockId: string) => one(op01IcssS5.get('interlocks') as unknown as ReadonlyArray<Row & { readonly condition: { readonly all?: ReadonlyArray<Term> }; readonly activeWhen?: Term }>, r => r.interlockId === interlockId, `op01-icss-s5#interlocks[interlockId=${interlockId}]`)

/** The term of the permissive `interlockId` that is false now (its tag); undefined where the command may pass. */
// spec: control/icss-architecture.md#interlocks
export const permissiveRefusal = (interlockId: string, read: PermissiveRead, pointId: string): string | undefined => {
  const { condition, activeWhen } = rowOf(interlockId)
  // A term that decides whether the test applies counts as true on a bad reading (its row's `notValidCountsAs`).
  if (activeWhen !== undefined && read(activeWhen.tagId!) !== undefined && !holds(activeWhen, read, pointId)) return undefined
  const failed = condition.all!.find(term => !holds(term, read, pointId))
  return failed === undefined ? undefined : (failed.tagId ?? failed.not!.tagId!)
}
/** The transmitter whose reading keeps a second oil valve shut (op01-ce-s6b#openConditions): the oil bay before it not above
 * the page's release level. Both its transmitters read the same `oilBay_m` here; undefined for any other valve. */
// spec: safety/cause-and-effect.md#the-matrix
export const secondOilValveRefusal = (valveTag: string, oilBay_m: (vessel: string) => number): string | undefined => {
  const row = op01CeS6b.get('openConditions').find(r => r.valveTag === valveTag), vessel = /causeId=(\w+)-oil-bay-/.exec(row?.causeRef ?? '')?.[1]
  return row === undefined || vessel === undefined || oilBay_m(vessel) > row.releaseAbove_si ? undefined : row.readingTag
}
/** The flare drum's drain valve opens on the drum's level, which isn't calculated: a term without its reading is false. */
// spec: control/icss-architecture.md#interlocks
export const drainValveRefusal = (valveTag: string): string | undefined => (valveTag === op01SFlareS5.get('drainValve').tag ? rowOf('43XV0001-open').condition.all![0]!.tagId : undefined)
/** The travel the inlet choke may always be sent to, or below. */
// spec: control/icss-architecture.md#interlocks
export const inletChokeMinimumTravel = (): number => op01SHubInletS4.get('inletChokeMinimumTravel_fraction')
