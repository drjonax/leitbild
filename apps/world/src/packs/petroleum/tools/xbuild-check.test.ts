import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { anchorsOf, formatFinding, runChecks, slugOf, type Finding } from './xbuild-check.ts'

const page = 'control/alarms.md'
const wiki = 'wiki/world/packs/petroleum/reference-designs/op-01'
const pageText = '# Alarms\n\n## Alarm log (plant → IO)\n\n## Rules\n\n### Rules\n\n```\n## Not a heading\n```\n\n## Other\n'

let root = ''
let petrokb = ''
let pin = ''
let packRoot = ''

const write = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const git = (...args: string[]): string => {
  const r = Bun.spawnSync(['git', '-C', petrokb, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  if (r.exitCode !== 0) throw new Error(r.stderr.toString())
  return r.stdout.toString().trim()
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'xbuild-check-'))
  petrokb = join(root, 'petrokb')
  mkdirSync(petrokb)
  git('init', '-q')
  write(join(petrokb, wiki, page), pageText)
  write(join(petrokb, 'contracts/op01-alarms.json'), JSON.stringify({ fence: 'op01-alarms', owner: page }))
  write(join(petrokb, 'contracts/op01-other.json'), JSON.stringify({ fence: 'op01-other', owner: 'model/other.md' }))
  git('add', '.')
  git('commit', '-q', '-m', 'fixture')
  pin = git('rev-parse', 'HEAD')
  // The working tree differs from the pin: the check must not see this heading.
  write(join(petrokb, wiki, page), `${pageText}\n## Working tree only\n`)

  const app = join(root, 'app')
  packRoot = join(app, 'src/packs/petroleum')
  write(join(app, 'node_modules/.bin/tsc'), "#!/bin/sh\necho \"src/packs/petroleum/kernel/a.ts(3,5): error TS2322: bad type\"\necho \"src/other/x.ts(1,1): error TS1: elsewhere\"\nexit 2\n")
  chmodSync(join(app, 'node_modules/.bin/tsc'), 0o755)
  write(join(packRoot, 'tools/budgets.json'), JSON.stringify({
    pin,
    modules: {
      'kernel/': { estimate: 10, headings: [`${page}#rules-1`, `${page}#alarm-log-plant--io`], shareEstimateWith: ['big.ts'] },
      'big.ts': { estimate: 10, headings: [page], shareEstimateWith: ['kernel/'] },
      'runtime/': { estimate: 100, headings: ['model/other.md'] },
      'tools/': { estimate: 100, plumbing: true, headings: [] },
      'blocks/': { generated: true, estimate: 0, headings: [] },
    },
  }))
  write(join(packRoot, 'kernel/a.ts'), [
    "import { op01Alarms } from '../blocks/op01-alarms.ts'", //                      1 ok: owner page admitted
    "import { z } from 'zod'", //                                                     2 boundary
    "import { x } from '../runtime/x.ts'", //                                         3 boundary
    '// spec: control/alarms.md#alarm-log-plant--io', //                              4 ok
    'export const f = (a: number) => a * 2 + 1 - 1 + 0', //                          5 ok
    '/** Doc. */', //                                                                 6
    'export function g(): number { return 3 }', //                                    7 missing-spec, literal
    "export const h = 'text 42' // 7 in comment", //                                  8 ok
    'export const k = 0.5 // xbuild:literal fixture reason', //                       9 ok
    'export const m = 1e3 // xbuild:literal ', //                                     10 literal (empty reason)
    '// spec: control/alarms.md#rules-1', //                                          11 ok (duplicate suffix)
    'export const n = <T>(v: T) => v', //                                             12 ok
    '// spec: control/alarms.md#not-a-heading', //                                    13 unresolved, out-of-slice
    '// spec: control/alarms.md#working-tree-only', //                                14 unresolved, out-of-slice
    '// spec: control/alarms.md#other', //                                            15 out-of-slice
    '// spec: model/missing.md#x', //                                                 16 unresolved, out-of-slice
    'export type T = number', //                                                      17 ok
    'export class E extends Error {}', //                                             18 ok
    'export const re = /a-z0-9/', //                                                  19 ok
    "import { o } from '../blocks/op01-other.ts'", //                                 20 unused-input
  ].join('\n') + '\n')
  write(join(packRoot, 'big.ts'), '// spec: control/alarms.md#other\nexport const b = 0\n'.repeat(3))
  write(join(packRoot, 'runtime/x.ts'), "import { op01Alarms } from '../blocks/op01-alarms.ts'\nexport const x = 9\n")
  write(join(packRoot, 'tools/t.ts'), `export const t = () => 0\n// spec: ${page}#rules\n`)
  write(join(packRoot, 'kernel/a.test.ts'), "import { test } from 'bun:test'\nexport const big = 77\n")
  write(join(packRoot, 'loose.ts'), 'export const l = 0\n')
  write(join(packRoot, 'blocks/reader.ts'), 'export const defineBlock = 0\n')
  write(join(packRoot, 'blocks/op01-alarms.ts'), `import { defineBlock } from './reader.ts'\nconst m = {"pin":"${pin}"}\n`)
  write(join(packRoot, 'blocks/op01-other.ts'), "import { defineBlock } from './reader.ts'\nimport { y } from '../kernel/a.ts'\nconst m = {\"pin\":\"0000000\"}\n")
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

const at = (fs: Finding[]): string[] => fs.map(f => `${f.level} ${f.code} ${f.file}:${f.line}`).sort()

describe('xbuild-check', () => {
  test.each([
    ['Alarm log (plant → IO)', 'alarm-log-plant--io'],
    ['OE-01 Component balance, per phase', 'oe-01-component-balance-per-phase'],
    ['See [the page](x.md) `code`', 'see-the-page-code'],
    ['snake_case Ünits', 'snake_case-ünits'],
  ])('slug of %p is %p', (heading, slug) => expect(slugOf(heading)).toBe(slug))

  test('anchors suffix repeats and skip fenced code', () => {
    expect([...anchorsOf(pageText)]).toEqual(['alarms', 'alarm-log-plant--io', 'rules', 'rules-1', 'other'])
  })

  const cases: Array<[string, { module?: string; types: boolean }, string[]]> = [
    ['types keeps pack diagnostics only', { types: true }, ['error types kernel/a.ts:3']],
    ['spec-unresolved reads the page at the pin', { types: false }, ['error spec-unresolved kernel/a.ts:13', 'error spec-unresolved kernel/a.ts:14', 'error spec-unresolved kernel/a.ts:16']],
    ['out-of-slice', { types: false }, ['error out-of-slice kernel/a.ts:13', 'error out-of-slice kernel/a.ts:14', 'error out-of-slice kernel/a.ts:15', 'error out-of-slice kernel/a.ts:16', 'error out-of-slice tools/t.ts:2']],
    ['missing-spec', { types: false }, ['error missing-spec kernel/a.ts:7']],
    ['literal', { types: false }, ['error literal kernel/a.ts:10', 'error literal kernel/a.ts:7', 'error literal runtime/x.ts:2']],
    ['boundary', { types: false }, ['error boundary blocks/op01-other.ts:2', 'error boundary kernel/a.ts:2', 'error boundary kernel/a.ts:3']],
    ['over-budget sums shared modules', { types: false }, ['error over-budget kernel/:1']],
    ['unbudgeted', { types: false }, ['warn unbudgeted loose.ts:1']],
    ['unused-input', { types: false }, ['warn unused-input kernel/a.ts:20', 'warn unused-input runtime/x.ts:1']],
    ['stale-block', { types: false }, ['error stale-block blocks/op01-other.ts:1']],
    ['--module limits file checks; blocks always checked', { module: 'runtime/', types: false }, ['error boundary blocks/op01-other.ts:2', 'error literal runtime/x.ts:2', 'error stale-block blocks/op01-other.ts:1', 'warn unused-input runtime/x.ts:1']],
  ]
  test.each(cases)('%s', (name, opts, expected) => {
    const findings = runChecks({ packRoot, petrokb, ...opts })
    const code = name.startsWith('--module') ? undefined : name.split(' ')[0]
    const got = at(code === undefined ? findings : findings.filter(f => f.code === code))
    expect(got).toEqual([...expected].sort())
  })

  test('finding format', () => {
    expect(formatFinding({ level: 'warn', code: 'x', file: 'a.ts', line: 3, message: 'm' })).toBe('warn x a.ts:3 m')
  })

  test('the CLI refuses to run without a petroKB path', () => {
    const r = Bun.spawnSync(['bun', 'run', join(import.meta.dir, 'xbuild-check.ts')], { env: { ...process.env, XBUILD_PETROKB: '' } })
    expect(r.exitCode).toBe(1)
    expect(r.stderr.toString()).toContain('--petrokb')
  })
})
