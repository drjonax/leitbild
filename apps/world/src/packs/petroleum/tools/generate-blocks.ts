// Codegen (xbuild unit `codegen`, LB): writes blocks/<fence>.ts from petroKB at the pin.
// Usage: bun run src/packs/petroleum/tools/generate-blocks.ts --petrokb <repo> --pin <sha> [fence | rc03-case-inputs ...]
// Reads contracts/<fence>.json and the owner page with `git show <pin>:<path>`, never a working tree.
// Fails on a key whose contract type disagrees with the block value (a string or boolean where a number is wanted).
// Also writes blocks/rc03-case-inputs.ts from two receipt input files (D-28, W-16), each refused unless its sha256 is
// the one every receipt listing it states.
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const wikiRoot = 'wiki/world/packs/petroleum/reference-designs/op-01'

export const pinnedFences = [
  'op01-hot-reference', 'op01-fluid-basis', 'op01-reference-configurations', 'op01-template-parameters',
  'op01-control-location-states', 'op01-icss', 'op01-s-separation', 'op01-s-compression', 'op01-s-scrubbers-coolers',
  'op01-alarms', 'op01-design-basis', 'op01-loops-separation', 'op01-property-method', 'op01-fluid-catalogue', 'op01-s1-gates',
  'op01-rc-reference-outputs', 'op01-s-anti-surge', 'op01-fluid-molar-masses',
  // plan-RC-03: the HP vessel (RC-03), and the MP, LP and coalescer limits the F1 envelope run compares (3b).
  'op01-s-hp-separator', 'op01-s-mp-separator', 'op01-s-lp-separator', 'op01-s-coalescer-stabilisation',
  // S2 (xbuild 2026-12-12-s2, plan row 0a; REL: op01-production-profiles-cg only if a key reads it).
  'op01-s2-gates', 'op01-rf1-s2', 'op01-template-parameters-s2', 'op01-connection-items', 'op01-c-multiphase-pipeline',
  'op01-design-basis-s2', 'op01-property-method-s2', 'op01-s-separation-s2', 'op01-s-hub-inlet', 'op01-loops-hub-inlet',
  'op01-cg-wells', 'op01-cg-trees-chokes', 'op01-ce-s2', 'op01-ce-cross', 'op01-shutdown-levels-cg', 'op01-sif-s2',
  'op01-alarms-s2', 'op01-field-hot-reference', 'op01-rc-reference-outputs-s2',
] as const

/** RC-03's case inputs (W-16, D-28): each judgement key of a receipt input file, with the receipts that list it. */
const rc03CaseInputFiles = [
  { file: 'calc/rc03-reference-s1/inputs.json', keys: ['surgeStart_s', 'simulationTime_s'], receipts: ['calc/rc03-reference-s1/receipt.json'] },
  {
    file: 'calc/loops-separation-tuning-s1/inputs.json', keys: ['designSurgeDuration_s', 'settlingBand_m'],
    receipts: ['calc/loops-separation-tuning-s1/receipt.json', 'calc/rc03-reference-s1/receipt.json'],
  },
] as const
export const rc03CaseInputsModule = 'rc03-case-inputs'

const args = process.argv.slice(2)
const option = (name: string): string => {
  const index = args.indexOf(name)
  const value = index < 0 ? undefined : args[index + 1]
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
}

const gitShow = (repo: string, pin: string, path: string): string => {
  const result = Bun.spawnSync(['git', '-C', repo, 'show', `${pin}:${path}`])
  if (result.exitCode !== 0) throw new Error(`git show ${pin}:${path} failed: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

const checkType = (fence: string, key: string, wanted: string, value: unknown): void => {
  const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
  if (wanted === 'number' && actual !== 'number') throw new Error(`${fence}#${key}: contract wants a number, block holds ${actual}`)
  if (wanted === 'array' && actual !== 'array') throw new Error(`${fence}#${key}: contract wants an array, block holds ${actual}`)
  if (wanted === 'string' && actual !== 'string') throw new Error(`${fence}#${key}: contract wants a string, block holds ${actual}`)
  if (wanted === 'object' && actual !== 'object') throw new Error(`${fence}#${key}: contract wants an object, block holds ${actual}`)
}

const camel = (fence: string): string => fence.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())

export const generateFence = (repo: string, pin: string, fence: string): string => {
  const contract = JSON.parse(gitShow(repo, pin, `contracts/${fence}.json`)) as {
    owner: string
    keys: Record<string, { type: string; unit?: string; class?: string }>
  }
  const pagePath = `${wikiRoot}/${contract.owner}`
  const page = gitShow(repo, pin, pagePath)
  const match = new RegExp('```' + fence + '\\n([\\s\\S]*?)\\n```').exec(page)
  if (!match?.[1]) throw new Error(`${fence}: no strict block on ${contract.owner} at ${pin}`)
  const block = JSON.parse(match[1]) as Record<string, unknown>
  for (const key of Object.keys(block)) if (!(key in contract.keys)) throw new Error(`${fence}#${key}: in the block but not in the contract`)
  const keys: Record<string, { type: string; unit?: string; class: string }> = {}
  const absent: string[] = []
  for (const [key, spec] of Object.entries(contract.keys)) {
    keys[key] = { type: spec.type, ...(spec.unit === undefined ? {} : { unit: spec.unit }), class: spec.class ?? 'B' }
    if (key in block) checkType(fence, key, spec.type, block[key])
    else absent.push(key)
  }
  const meta = { fence, pin, page: contract.owner, pageSha256: sha256(page), blockSha256: sha256(match[1]), keys, absent }
  const keyUnion = Object.keys(contract.keys).map(key => JSON.stringify(key)).join(' | ')
  return [
    `// Generated by tools/generate-blocks.ts from petroKB ${pin}:${pagePath}. Do not edit; regenerate in a repin unit.`,
    `import { defineBlock } from './reader.ts'`,
    ``,
    `// The strict block as it stands on the page at the pin.`,
    `const data = ${JSON.stringify(block)}`,
    ``,
    `export type ${camel(fence)}Key = ${keyUnion}`,
    `export const ${camel(fence)} = defineBlock<typeof data, ${camel(fence)}Key>(${JSON.stringify(meta)}, data)`,
    ``,
  ].join('\n')
}

/** blocks/rc03-case-inputs.ts: refuses a file whose sha256 differs from a receipt's entry, or a key that is absent or
 * not a number; the `pin` meta lets xbuild:check's stale-block rule cover it. */
export const generateRc03CaseInputs = (repo: string, pin: string): string => {
  const sources: Array<{ file: string; sha256: string; receipts: string[] }> = []
  const inputs: Record<string, { value: number; source: string }> = {}
  for (const { file, keys, receipts } of rc03CaseInputFiles) {
    const text = gitShow(repo, pin, file)
    const hash = sha256(text)
    for (const receiptPath of receipts) {
      const receipt = JSON.parse(gitShow(repo, pin, receiptPath)) as { inputs?: ReadonlyArray<{ file?: string; path?: string; sha256?: string }> }
      const listed = (receipt.inputs ?? []).filter(entry => (entry.file ?? entry.path) === file)
      if (listed.length !== 1) throw new Error(`${receiptPath}: expected one inputs entry for ${file}, found ${listed.length}`)
      if (listed[0]!.sha256 !== hash) throw new Error(`${file}: sha256 ${hash} differs from ${receiptPath}'s ${listed[0]!.sha256}`)
    }
    const judgement = (JSON.parse(text) as { judgement?: Record<string, { value?: unknown }> }).judgement ?? {}
    for (const key of keys) {
      const value = judgement[key]?.value
      if (typeof value !== 'number') throw new Error(`${file}#judgement.${key}: absent or not a number at ${pin}`)
      inputs[key] = { value, source: `${file}#judgement.${key}` }
    }
    sources.push({ file, sha256: hash, receipts: [...receipts] })
  }
  return [
    `// Generated by tools/generate-blocks.ts from petroKB ${pin}:${rc03CaseInputFiles.map(item => item.file).join(', ')}. Do not edit; regenerate in a repin unit.`,
    `// RC-03's case inputs (W-16, D-28), each file checked by the sha256 its receipts list. W-16 asks op01-rc-reference-outputs#rc03 to carry them.`,
    ``,
    `export const rc03CaseInputsMeta = ${JSON.stringify({ pin, sources })}`,
    ``,
    `export const rc03CaseInputs = ${JSON.stringify(inputs)}`,
    ``,
  ].join('\n')
}

if (import.meta.main) {
  const repo = option('--petrokb')
  const pin = option('--pin')
  const requested = args.filter((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'))
  const fences = requested.length > 0 ? requested : [...pinnedFences, rc03CaseInputsModule]
  const outDir = join(import.meta.dir, '..', 'blocks')
  for (const fence of fences) {
    writeFileSync(join(outDir, `${fence}.ts`), fence === rc03CaseInputsModule ? generateRc03CaseInputs(repo, pin) : generateFence(repo, pin, fence))
    console.log(`blocks/${fence}.ts at ${pin}`)
  }
}
