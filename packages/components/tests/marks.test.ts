// Step 1's pass marks, kept as tests so they hold later too.
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const src = join(import.meta.dir, '..', 'src')
test('the model touches no file, clock or runtime', () => {
  expect(readFileSync(join(src, 'model.ts'), 'utf8')).not.toMatch(/\bnode:|\bBun\.|\bimport\b|\bDate\b|\bprocess\b/)
})
test('model and reader stay small (27 KB, owner 2026-12-09)', () => {
  expect(statSync(join(src, 'model.ts')).size + statSync(join(src, 'reader.ts')).size).toBeLessThanOrEqual(27 * 1024)
})
// Step 2's vocabulary (frames, ports, shape, carried) lives beside the model, pure like it, with its own mark.
test('the sections touch no file, clock or runtime, and import only the model', () => {
  const text = readFileSync(join(src, 'sections.ts'), 'utf8')
  expect(text).not.toMatch(/\bnode:|\bBun\.|\bDate\b|\bprocess\b/)
  expect([...text.matchAll(/\bfrom '([^']+)'/g)].map(m => m[1])).toEqual(['./model.ts'])
})
test('the sections stay small (11 KB, a mark set by step 2)', () => {
  expect(statSync(join(src, 'sections.ts')).size).toBeLessThanOrEqual(11 * 1024)
})
test('a cold read of 31 components with 300 values each takes under 50 ms', async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'components-')), 'big')
  for (let i = 0; i < 31; i++) {
    mkdirSync(join(root, `c${i}`), { recursive: true })
    const props = Array.from({ length: 300 }, (_, j) => `p${j} = { value = "${i + j / 1000} m", range = 0.001 }`).join('\n')
    writeFileSync(join(root, `c${i}`, 'component.toml'), `label = "C${i}"\n[origin]\nmade = "generated"\nclass = "assumed"\nevidence = "x"\n[properties]\n${props}\n`)
  }
  const t = performance.now(), { read } = await import('../src/reader.ts'), lib = read([root])
  expect(performance.now() - t).toBeLessThan(50)
  expect(lib.comps.size).toBe(31)
})
// Step 7's parts and connections live beside the sections, pure like them, with their own mark.
test('the parts touch no file, clock or runtime, and import only the model and the sections', () => {
  const text = readFileSync(join(src, 'parts.ts'), 'utf8')
  expect(text).not.toMatch(/\bnode:|\bBun\.|\bDate\b|\bprocess\b/)
  expect([...text.matchAll(/\bfrom '([^']+)'/g)].map(m => m[1])).toEqual(['./model.ts', './sections.ts'])
})
test('the parts stay small (6 KB, a mark set by step 7)', () => {
  expect(statSync(join(src, 'parts.ts')).size).toBeLessThanOrEqual(6 * 1024)
})
// Step 4's renames and releases, each with its own mark. Neither touches a file.
for (const [file, from, kb] of [['names.ts', ['./model.ts', './sections.ts'], 6], ['release.ts', ['./digest.ts', './model.ts', './names.ts', './parts.ts'], 10]] as const) {
  test(`${file} imports only ${from.join(', ')} and stays under ${kb} KB (marks set by step 4)`, () => {
    const text = readFileSync(join(src, file), 'utf8')
    expect(text).not.toMatch(/\bnode:|\bDate\b|\bprocess\b/)
    expect([...text.matchAll(/\bfrom '([^']+)'/g)].map(m => m[1])).toEqual([...from])
    expect(statSync(join(src, file)).size).toBeLessThanOrEqual(kb * 1024)
  })
}
// Step 5's placement lives beside the parts, pure like them, importing only the model and the parts, with its own mark.
test('placement touches no file, clock or runtime, imports only the model and the parts, and stays under 10 KB (a mark set by step 5)', () => {
  const text = readFileSync(join(src, 'place.ts'), 'utf8')
  expect(text).not.toMatch(/\bnode:|\bBun\.|\bDate\b|\bprocess\b/)
  expect([...text.matchAll(/\bfrom '([^']+)'/g)].map(m => m[1])).toEqual(['./model.ts', './parts.ts'])
  expect(statSync(join(src, 'place.ts')).size).toBeLessThanOrEqual(10 * 1024)
})
