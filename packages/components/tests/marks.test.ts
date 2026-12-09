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
