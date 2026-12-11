// xbuild check (xbuild unit H1 `xbuild-check-script`, LB): types, traceability, slice, literals, boundaries, budgets, pin.
// Usage: bun run xbuild:check [--module <pack-relative path>] [--quiet] [--no-types] [--petrokb <repo path>]
// The petroKB repo comes from --petrokb or XBUILD_PETROKB; pages and contracts are read with `git show <pin>:<path>`,
// never from a working tree. Pin and module budgets come from tools/budgets.json (longest matching path prefix wins).
//
// Codes (a finding prints as `error|warn <code> <file>:<line> <message>`; exit 1 on any error):
//   types            tsc --noEmit -p tsconfig.json, diagnostics under src/packs/petroleum/ only (skip with --no-types).
//   spec-unresolved  a line starting `// spec: <page>#<slug>` names no heading of the page at the pin (GitHub slugs, -1/-2 for repeats).
//   out-of-slice     the spec heading is not admitted by the module's budget `headings`.
//   missing-spec     an exported function in a non-plumbing, non-generated module has no `// spec:` line in the comment
//                    block above it (up to the previous code line). Detection is textual: `export function`, or
//                    `export const x = (`, `= async (`, `= <T>(`, `= x =>`, `= function`.
//   literal          a numeric literal other than 0, 1, 2 (so -1 passes) in non-test, non-blocks code, unless the line
//                    carries `// xbuild:literal <reason>`. Strings, template text, comments and regex literals are
//                    skipped; array indices and `.at(` arguments are not special.
//   boundary         kernel/ imports only kernel/ and blocks/; blocks/ imports only blocks/reader.ts (test files exempt).
//   over-budget      non-test lines per module (summed over shareEstimateWith) above 1.5 x estimate.
//   unbudgeted       (warn) a pack file under no budget module.
//   unused-input     (warn, an approximation) a module imports blocks/<fence>.ts while none of its admitted headings is
//                    on the fence's owner page (contracts/<fence>.json `owner` at the pin).
//   stale-block      a generated blocks/<fence>.ts does not record "pin":"<budgets.pin>". Always runs, even with --module.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'

const wikiRoot = 'wiki/world/packs/petroleum/reference-designs/op-01'
const packPrefix = 'src/packs/petroleum/'
const budgetFactor = 1.5 // xbuild:literal over-budget threshold fixed by the xbuild skill

export interface Finding { readonly level: 'error' | 'warn'; readonly code: string; readonly file: string; readonly line: number; readonly message: string }
interface ModuleBudget { estimate: number; plumbing?: boolean; generated?: boolean; headings: string[]; shareEstimateWith?: string[] }
interface Budgets { pin: string; modules: Record<string, ModuleBudget> }
export interface CheckOptions { readonly packRoot: string; readonly petrokb: string; readonly module?: string; readonly types: boolean }

export const formatFinding = (f: Finding): string => `${f.level} ${f.code} ${f.file}:${f.line} ${f.message}`

/** GitHub heading anchor: lowercase, keep letters, digits, spaces, hyphens, underscores; spaces become hyphens. */
export const slugOf = (heading: string): string =>
  heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')

/** Every anchor of a markdown page, repeats suffixed -1, -2 as GitHub does; fenced code is skipped. */
export const anchorsOf = (markdown: string): Set<string> => {
  const seen = new Map<string, number>()
  const anchors = new Set<string>()
  let fenced = false
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    const match = fenced ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (!match) continue
    const base = slugOf(match[1] ?? '')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    anchors.add(count === 0 ? base : `${base}-${count}`)
  }
  return anchors
}

const gitShowCache = new Map<string, string | undefined>()
const gitShow = (repo: string, pin: string, path: string): string | undefined => {
  const key = `${repo}\0${pin}\0${path}`
  if (!gitShowCache.has(key)) {
    const result = Bun.spawnSync(['git', '-C', repo, 'show', `${pin}:${path}`])
    gitShowCache.set(key, result.exitCode === 0 ? result.stdout.toString() : undefined)
  }
  return gitShowCache.get(key)
}

const listTs = (root: string, dir = ''): string[] =>
  readdirSync(join(root, dir)).flatMap(name => {
    const rel = dir === '' ? name : `${dir}/${name}`
    if (name === 'node_modules') return []
    if (statSync(join(root, rel)).isDirectory()) return listTs(root, rel)
    return name.endsWith('.ts') ? [rel] : []
  }).sort()

const moduleOf = (budgets: Budgets, rel: string): string | undefined =>
  Object.keys(budgets.modules).filter(key => rel.startsWith(key)).sort((a, b) => b.length - a.length)[0]

const isTest = (rel: string): boolean => rel.endsWith('.test.ts')
const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length

/** Code text of each line with strings, template text, comments and regex literals blanked; state crosses lines. */
export const codeOnly = (lines: readonly string[]): string[] => {
  let state: 'code' | 'block' | 'template' = 'code'
  return lines.map(line => {
    let out = ''
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i] ?? ''
      const next = line[i + 1] ?? ''
      if (state === 'block') { if (c === '*' && next === '/') { state = 'code'; i += 1 } out += ' '; continue }
      if (state === 'template') { if (c === '\\') i += 1; else if (c === '`') state = 'code'; out += ' '; continue }
      if (c === '/' && next === '/') break
      if (c === '/' && next === '*') { state = 'block'; i += 1; out += ' '; continue }
      if (c === '`') { state = 'template'; out += ' '; continue }
      const regexStart = c === '/' && /(^|[(,=:[!&|?{};]|return)\s*$/.test(out)
      if (c === '"' || c === "'" || regexStart) {
        for (i += 1; i < line.length && line[i] !== c; i += 1) if (line[i] === '\\') i += 1
        out += ' '
        continue
      }
      out += c
    }
    return out
  })
}

const numberPattern = /(?<![\w$.])(0[xXbBoO][\da-fA-F_]+n?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?|\.\d[\d_]*(?:[eE][+-]?\d+)?)(?![\w$])/g
const allowedNumbers = new Set([0, 1, 2])

const importsOf = (text: string): Array<{ spec: string; line: number }> =>
  [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map(m => ({ spec: m[1] ?? '', line: lineAt(text, m.index ?? 0) }))

const exportedFunction = /^export\s+(?:default\s+)?(?:async\s+)?function\b|^export\s+const\s+[\w$]+[^=]*=\s*(?:async\s+)?(?:function\b|<[^>]*>\s*\(|\(|[\w$]+\s*=>)/

const hasSpecAbove = (lines: readonly string[], index: number): boolean => {
  for (let i = index - 1; i >= 0; i -= 1) {
    const t = (lines[i] ?? '').trim()
    if (t === '') continue
    if (!(t.startsWith('//') || t.startsWith('/*') || t.startsWith('*'))) return false
    if (/^\/\/\s*spec:/.test(t)) return true
  }
  return false
}

export const runChecks = (options: CheckOptions): Finding[] => {
  const { packRoot, petrokb } = options
  const budgets = JSON.parse(readFileSync(join(packRoot, 'tools/budgets.json'), 'utf8')) as Budgets
  const findings: Finding[] = []
  const add = (level: Finding['level'], code: string, file: string, line: number, message: string): void => {
    findings.push({ level, code, file, line, message })
  }
  const only = options.module?.replace(/^\.\//, '')
  const all = listTs(packRoot)
  const files = all.filter(rel => only === undefined || rel.startsWith(only))
  if (only !== undefined && files.length === 0) add('error', 'no-files', only, 0, 'no pack .ts file under this path')

  if (options.types) {
    const appRoot = resolve(packRoot, '../../..')
    const result = Bun.spawnSync([join(appRoot, 'node_modules/.bin/tsc'), '--noEmit', '-p', 'tsconfig.json'], { cwd: appRoot })
    for (const line of result.stdout.toString().split('\n')) {
      const [, file = '', lineNo = '', message = ''] = /^(\S+?)\((\d+),\d+\): (?:error|warning) (.*)$/.exec(line) ?? []
      if (!file.startsWith(packPrefix)) continue
      const rel = file.slice(packPrefix.length)
      if (only === undefined || rel.startsWith(only)) add('error', 'types', rel, Number(lineNo), message)
    }
  }

  const ownerOf = (fence: string): string | undefined => {
    const text = gitShow(petrokb, budgets.pin, `contracts/${fence}.json`)
    return text === undefined ? undefined : (JSON.parse(text) as { owner?: string }).owner
  }
  const anchorCache = new Map<string, Set<string> | undefined>()
  const anchors = (page: string): Set<string> | undefined => {
    if (!anchorCache.has(page)) {
      const text = gitShow(petrokb, budgets.pin, `${wikiRoot}/${page}`)
      anchorCache.set(page, text === undefined ? undefined : anchorsOf(text))
    }
    return anchorCache.get(page)
  }

  const lineCounts = new Map<string, number>()
  const blockImports = new Map<string, Array<{ file: string; line: number; fence: string }>>()
  for (const rel of files) {
    const text = readFileSync(join(packRoot, rel), 'utf8')
    const lines = text.split('\n')
    const key = moduleOf(budgets, rel)
    const budget = key === undefined ? undefined : budgets.modules[key]
    if (key === undefined || budget === undefined) { add('warn', 'unbudgeted', rel, 1, 'file lies under no module in tools/budgets.json'); continue }
    if (budget.generated) continue
    const test = isTest(rel)
    if (!test) lineCounts.set(key, (lineCounts.get(key) ?? 0) + (text.endsWith('\n') ? lines.length - 1 : lines.length))

    lines.forEach((line, i) => {
      const spec = /^\s*\/\/\s*spec:\s*(\S+)/.exec(line)?.[1]
      if (spec === undefined) return
      const [page = '', slug] = spec.split('#')
      const found = anchors(page)
      if (found === undefined) add('error', 'spec-unresolved', rel, i + 1, `${spec}: page not found at pin ${budgets.pin.slice(0, 7)}`) // xbuild:literal short-sha length
      else if (slug === undefined || !found.has(slug)) add('error', 'spec-unresolved', rel, i + 1, `${spec}: no such heading on the page at the pin`)
      const admitted = budget.headings.some(h => h === spec || (!h.includes('#') && h === page))
      if (!admitted) add('error', 'out-of-slice', rel, i + 1, `${spec}: not among the headings of module ${key}`)
    })
    if (test) continue

    if (!budget.plumbing) lines.forEach((line, i) => {
      if (exportedFunction.test(line) && !hasSpecAbove(lines, i)) add('error', 'missing-spec', rel, i + 1, `exported function without a // spec: line: ${line.trim().slice(0, 80)}`) // xbuild:literal message width
    })

    codeOnly(lines).forEach((code, i) => {
      if (/\/\/\s*xbuild:literal\s+\S/.test(lines[i] ?? '')) return
      for (const m of code.matchAll(numberPattern)) {
        const raw = m[1] ?? ''
        if (!allowedNumbers.has(Number(raw.replace(/_/g, '').replace(/n$/, '')))) add('error', 'literal', rel, i + 1, `numeric literal ${raw} without // xbuild:literal <reason>`)
      }
    })

    for (const imp of importsOf(text)) {
      const target = imp.spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(rel), imp.spec)) : undefined
      const fence = target === undefined ? undefined : /^blocks\/([\w-]+)\.ts$/.exec(target)?.[1]
      if (fence !== undefined && fence !== 'reader') blockImports.set(key, [...(blockImports.get(key) ?? []), { file: rel, line: imp.line, fence }])
      if (rel.startsWith('kernel/') && !(target?.startsWith('kernel/') || target?.startsWith('blocks/'))) {
        add('error', 'boundary', rel, imp.line, `kernel/ may import only kernel/ and blocks/, not '${imp.spec}'`)
      }
    }
  }

  const seenGroups = new Set<string>()
  for (const [key, budget] of Object.entries(budgets.modules)) {
    if (budget.generated || !lineCounts.has(key)) continue
    const group = [key, ...(budget.shareEstimateWith ?? [])].sort()
    if (seenGroups.has(group.join('|'))) continue
    seenGroups.add(group.join('|'))
    const groupLines = all.filter(rel => !isTest(rel) && group.includes(moduleOf(budgets, rel) ?? ''))
      .reduce((sum, rel) => sum + readFileSync(join(packRoot, rel), 'utf8').replace(/\n$/, '').split('\n').length, 0)
    if (groupLines > budgetFactor * budget.estimate) {
      add('error', 'over-budget', key, 1, `${groupLines} lines in ${group.join(' + ')} exceeds ${budgetFactor} x estimate ${budget.estimate}`)
    }
  }

  for (const [key, uses] of blockImports) {
    const budget = budgets.modules[key]
    if (budget === undefined || budget.plumbing || budget.headings.length === 0) continue
    const pages = new Set(budget.headings.map(h => h.split('#')[0]))
    for (const use of uses) {
      const owner = ownerOf(use.fence)
      if (owner === undefined) add('warn', 'unused-input', use.file, use.line, `contracts/${use.fence}.json not found at the pin`)
      else if (!pages.has(owner)) add('warn', 'unused-input', use.file, use.line, `imports ${use.fence} (owner ${owner}) but no admitted heading of module ${key} is on that page`)
    }
  }

  // Blocks: boundary and pin, over the whole blocks/ folder regardless of --module.
  for (const rel of all.filter(r => r.startsWith('blocks/') && !isTest(r))) {
    const text = readFileSync(join(packRoot, rel), 'utf8')
    for (const imp of importsOf(text)) {
      const target = imp.spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(rel), imp.spec)) : imp.spec
      if (rel === 'blocks/reader.ts' || target !== 'blocks/reader.ts') add('error', 'boundary', rel, imp.line, `blocks/ may import only blocks/reader.ts, not '${imp.spec}'`)
    }
    if (rel !== 'blocks/reader.ts' && !text.includes(`"pin":"${budgets.pin}"`)) add('error', 'stale-block', rel, 1, `does not record "pin":"${budgets.pin}"; regenerate`)
  }
  return findings
}

const main = (): number => {
  const args = process.argv.slice(2)
  const value = (name: string): string | undefined => {
    const index = args.indexOf(name)
    return index < 0 ? undefined : args[index + 1]
  }
  const petrokb = value('--petrokb') ?? process.env.XBUILD_PETROKB
  if (petrokb === undefined || petrokb === '') {
    console.error('xbuild:check: give the petroKB repo with --petrokb <path> or XBUILD_PETROKB; there is no default.')
    return 1
  }
  if (!existsSync(join(petrokb, '.git'))) {
    console.error(`xbuild:check: ${petrokb} is not a git repository.`)
    return 1
  }
  const module = value('--module')
  const findings = runChecks({ packRoot: dirname(import.meta.dir), petrokb: resolve(petrokb), types: !args.includes('--no-types'), ...(module === undefined ? {} : { module }) })
  const quiet = args.includes('--quiet')
  for (const f of findings) if (!quiet || f.level === 'error') console.log(formatFinding(f))
  const errors = findings.filter(f => f.level === 'error').length
  console.log(`xbuild:check: ${errors} errors, ${findings.length - errors} warnings${module === undefined ? '' : ` (module ${module})`}`)
  return errors > 0 ? 1 : 0
}

if (import.meta.main) process.exit(main())
