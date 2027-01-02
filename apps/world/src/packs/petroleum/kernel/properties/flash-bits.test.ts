// The flash and the split give the same bits as before they were written on flat arrays: states saved with the answers of
// the code at commit 62950e0 (flash-bits.saved.json): line cells and vessels of RC-14 at rf1, throats, phases that are
// D-8 absent and logged, refusals with their texts, and the splits of traces.saved.json, whose last need two doubles.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import type { StateKSet } from './k-table.ts'
import { splitPhases } from './node-split.ts'
import { loadPropertyTableS2, s2PropertyFace } from './table-s2/adapter.ts'
import { collectPresenceMismatches, solvePS, solveUV, stateAtPT } from './uv.ts'
import saved from './flash-bits.saved.json'
import splits from './traces.saved.json'

const doubles = (text: string): Float64Array => new Float64Array(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer)
/** Every number of a value in reading order, and everything else beside its keys as one text. */
const parts = (value: unknown): { readonly numbers: Float64Array; readonly text: string } => {
  const numbers: number[] = [], text: string[] = []
  const read = (v: unknown): void => {
    if (typeof v === 'number') { numbers.push(v); text.push('#') }
    else if (ArrayBuffer.isView(v)) { const all = Array.from(v as Float64Array); numbers.push(...all); text.push(`#${all.length}`) }
    else if (Array.isArray(v)) { text.push('['); v.forEach(read); text.push(']') }
    else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) { if (x !== undefined) { text.push(k); read(x) } }
    else text.push(String(v))
  }
  read(value)
  return { numbers: Float64Array.from(numbers), text: text.join(' ') }
}
const answer = (evaluate: () => unknown) => {
  let result: unknown
  const { mismatches, states } = collectPresenceMismatches(() => { try { result = evaluate() } catch (error) { result = String(error) } })
  return parts({ result, mismatches, states })
}
const same = (now: ReturnType<typeof parts>, before: { readonly text: string; readonly numbers: string }) => {
  expect(now.text).toBe(before.text)
  const was = doubles(before.numbers)
  expect(now.numbers.length).toBe(was.length)
  expect([...now.numbers].flatMap((v, k) => (Object.is(v, was[k]) ? [] : [{ k, now: v, was: was[k] }]))).toEqual([])
}

const components = op01FluidBasis.get('components') as ReadonlyArray<string>, nc = components.length
const settings = { tolerance: 1e-14, maxIterations: 30 }
describe('the same bits as the code before', () => {
  test.each(saved.states)('$kind $name', s => {
    const face = s2PropertyFace(loadPropertyTableS2(), components, s.volumeId, s.familyId ?? undefined), x = doubles(s.input)
    const N = x.slice(0, nc), [a, b, p, T] = x.slice(nc) as unknown as [number, number, number, number], leftOut = s.leftOut === null ? undefined : Uint8Array.from(s.leftOut)
    same(answer(() => s.kind === 'UV' ? solveUV(face, N, a, b, { pressure_Pa: p, temperature_K: T }, settings, leftOut) : s.kind === 'PS' ? solvePS(face, N, a, p, T, settings, leftOut) : stateAtPT(face, N, p, T, true)), s)
  })
  const feeds = [...splits.splits, splits.dryCell, ...splits.firstWater].map(s => ({ s, feed: s.feed, leftOut: undefined as Uint8Array | undefined }))
    .concat(splits.dryingCell.feeds.map(feed => ({ s: { ...splits.dryingCell, feed, name: 'drying' } as never, feed, leftOut: Uint8Array.from(splits.dryingCell.leftOut) })))
  test('the splits of traces.saved.json', () => {
    expect(feeds.length).toBe(saved.splits.length)
    feeds.forEach(({ s, feed, leftOut }, k) => {
      const kset = { phases: s.ids, outletIds: s.ids, reference: s.ref, K: s.K.map(row => Float64Array.from(row)), carried: new Map(s.carried as unknown as Array<[number, number]>), ions: [20, 21], temperature_K: 300, cell: [0, 0], familyId: 'saved', belowFreezingAqueousCorner: false, water: 17 } as unknown as StateKSet
      same(answer(() => splitPhases(Float64Array.from(feed), kset, leftOut)), saved.splits[k]!)
    })
  })
})
