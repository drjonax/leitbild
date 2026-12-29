// Signals the logic reads and the model doesn't calculate: gas at a detector, undervoltage, a drive's own fault contact, the
// generator on the emergency board. A case or the instructor gives each one's truth; until then every detector is healthy
// and reads 0, and every status is off. A gas detector reads its truth through its response time (T90 of a first-order
// lag); a status is read at the next scan. A failed detector casts no vote. A failed status input reads `undefined`.
import { op01FireAndGas } from '../../blocks/op01-fire-and-gas.ts'
import { one } from '../../blocks/reader.ts'
import { unsupported } from '../unsupported.ts'

/** From `from_s` a detector goes from `start` towards `truth` (a share of the lower flammable limit); a status is 0 or 1. */
interface Given { readonly truth: number; readonly start: number; readonly from_s: number; readonly unavailable: boolean }
export interface SavedGiven { readonly now_s: number; readonly given: ReadonlyArray<readonly [string, Given]> }
export interface GivenSignals {
  readonly has: (tag: string) => boolean
  /** Why `tag` can't take `value` as its truth; undefined where it can. */
  readonly refusal: (tag: string, value: number | undefined) => string | undefined
  readonly give: (tag: string, truth: number, t_s: number) => void
  readonly fail: (tag: string, unavailable: boolean) => void
  /** The scan instant everything here is read at. */
  readonly at: (t_s: number) => void
  readonly now_s: () => number
  readonly read: (tag: string) => number | undefined
  /** The healthy detectors of a group at or above its set point for the alarm or for the action. */
  readonly votes: (groupId: string, setPoint: 'alarm' | 'action') => number
  readonly failed: (groupId: string) => number
  readonly saveState: () => SavedGiven
  readonly loadState: (saved: SavedGiven) => void
}

/** A detector group of the page: its point detectors, set points and times. The beams are not built. */
// spec: safety/fire-and-gas.md#voting
export const detectorGroup = (groupId: string) => {
  const row = one(op01FireAndGas.get('detection') as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.detectorGroupId === groupId, `op01-fire-and-gas#detection[detectorGroupId=${groupId}]`)
  const number = (key: string): number => (typeof row[key] === 'number' ? row[key] : unsupported('a contract change', `op01-fire-and-gas#detection[detectorGroupId=${groupId}].${key}`))
  return { points_count: Number(/point gas, (\d+)/.exec(String(row.detectorType))?.[1] ?? unsupported('a later case', `the detectors of ${groupId}, which are no gas points`)),
    alarm: number('setPointAlarm_si'), action: number('setPoint_si'), response_s: number('responseTime_s'), confirmDelay_s: number('confirmDelay_s') }
}

/** `statuses`: the status inputs by tag. `groups`: each detector group with the tag pattern (`{dd}`) of its points. */
// spec: safety/fire-and-gas.md#voting
// spec: model/instrumentation.md#measurement-chain
export const createGivenSignals = (statuses: ReadonlyArray<string>, groups: ReadonlyArray<{ readonly groupId: string; readonly tagPattern: string }>): GivenSignals => {
  const detectors = new Map(groups.flatMap(({ groupId, tagPattern }) => { const group = detectorGroup(groupId); return Array.from({ length: group.points_count }, (_, k) => [tagPattern.replace('{dd}', String(k + 1).padStart(2, '0')), { groupId, ...group }] as const) }))
  const known = new Set([...statuses, ...detectors.keys()])
  let given = new Map<string, Given>(), now = 0
  const at = (tag: string): Given => given.get(tag) ?? { truth: 0, start: 0, from_s: 0, unavailable: false }
  const reading = (tag: string): number => {
    const { truth, start, from_s } = at(tag), response_s = detectors.get(tag)?.response_s
    return response_s === undefined ? truth : truth + (start - truth) * 10 ** (-(now - from_s) / response_s) // xbuild:literal T90: the lag's e^(-t ln 10 / T90)
  }
  const of = (groupId: string) => [...detectors].filter(([, d]) => d.groupId === groupId)
  return {
    has: tag => known.has(tag),
    refusal: (tag, value) => (value === undefined ? `${tag}: the value it is given is missing` : detectors.has(tag) ? (value >= 0 ? undefined : `${tag}: a share of the lower flammable limit is not below 0`) : value === 0 || value === 1 ? undefined : `${tag} is on (1) or off (0)`),
    give: (tag, truth, t_s) => { given = new Map(given).set(tag, { ...at(tag), truth, start: reading(tag), from_s: t_s }) },
    fail: (tag, unavailable) => { given = new Map(given).set(tag, { ...at(tag), unavailable }) },
    at: t_s => { now = t_s },
    now_s: () => now,
    read: tag => (at(tag).unavailable ? undefined : reading(tag)),
    votes: (groupId, setPoint) => of(groupId).filter(([tag, d]) => !at(tag).unavailable && reading(tag) >= d[setPoint]).length,
    failed: groupId => of(groupId).filter(([tag]) => at(tag).unavailable).length,
    saveState: () => ({ now_s: now, given: [...given] }),
    loadState: s => { now = s.now_s; given = new Map(s.given) },
  }
}
