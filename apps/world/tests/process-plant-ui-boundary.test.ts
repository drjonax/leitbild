import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { isPlantRuntimeModule, pageLeaves } from './process-plant-runtime-modules.ts'

// No page loads the plant simulator (process-plant-runtime-modules.ts): from
// the World page's and the embed page's entries, through static, side-effect
// and dynamic imports and the workers they start, no source reaches the plant
// models, the solver or the runtime. Type-only imports are erased and aside;
// an inline `{ type … }` import counts, since verbatimModuleSyntax keeps it.

const src = join(import.meta.dir, '../src')

/** Every source a module loads at run time, each with the chain of imports that first reaches it. */
const reached = (entry: string): ReadonlyMap<string, ReadonlyArray<string>> => {
  const chains = new Map<string, ReadonlyArray<string>>([[entry, [entry]]])
  const pending = [entry]
  while (pending.length > 0) {
    const file = pending.shift()!
    if (!/\.(ts|svelte)$/.test(file)) continue
    const source = readFileSync(file, 'utf8')
    const specifiers = [
      ...[...source.matchAll(/(import|export)(\s+type)?\s+[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g)]
        .flatMap(match => match[2] !== undefined ? [] : [match[3] ?? match[4] ?? match[5]!]),
      ...[...source.matchAll(/new\s+URL\(\s*['"]([^'"]+\.ts)['"]\s*,\s*import\.meta\.url\s*\)/g)].map(match => match[1]!),
    ].filter(specifier => specifier.startsWith('.'))
    for (const specifier of specifiers) {
      const target = [resolve(dirname(file), specifier), `${resolve(dirname(file), specifier)}.ts`].find(path => existsSync(path) && statSync(path).isFile())
      if (target === undefined) throw new Error(`${relative(src, file)} imports ${specifier}, which resolves to no file`)
      if (chains.has(target)) continue
      chains.set(target, [...chains.get(file)!, target])
      pending.push(target)
    }
  }
  return new Map([...chains].map(([file, chain]) => [relative(src, file), chain.map(step => relative(src, step))]))
}

const pages = { 'World page': 'ui/main.ts', 'embed page': 'ui/embed/main.ts' } as const
const runtimeReachedFrom = (entry: string): ReadonlyArray<string> =>
  [...reached(join(src, entry))].filter(([file]) => isPlantRuntimeModule(file)).map(([, chain]) => chain.join(' > '))

describe('the plant simulator stays off the pages', () => {
  test('the walk finds the runtime where it is: World\'s derivation of a Plant\'s controls loads it', () => {
    expect(runtimeReachedFrom('packs/process-plant/operations/controls.ts').length).toBeGreaterThan(0)
  })

  for (const [page, entry] of Object.entries(pages)) {
    test(`the ${page} reaches no plant model, solver or runtime module`, () => {
      expect(runtimeReachedFrom(entry)).toEqual([])
    })
  }

  test('both pages still load the operation presenter that draws a Plant\'s controls (World\'s window tools, the faceplate\'s actions)', () => {
    for (const entry of Object.values(pages)) expect([...reached(join(src, entry)).keys()]).toContain('packs/process-plant/ui/displays/operation/operation-presenter.ts')
  })

  test('every leaf a page may load under the runtime\'s folders is loaded by one, and reaches no runtime module itself', () => {
    const loaded = new Set(Object.values(pages).flatMap(entry => [...reached(join(src, entry)).keys()]))
    expect([...pageLeaves.keys()].filter(leaf => !loaded.has(leaf))).toEqual([])
    for (const leaf of pageLeaves.keys()) expect([...reached(join(src, leaf)).keys()].filter(isPlantRuntimeModule)).toEqual([])
  })
})
