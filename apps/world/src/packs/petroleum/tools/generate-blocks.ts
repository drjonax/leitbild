// Codegen (xbuild unit `codegen`, LB): writes blocks/<fence>.ts from petroKB at the pin.
// Usage: bun run src/packs/petroleum/tools/generate-blocks.ts --petrokb <repo> --pin <sha> [fence | rc03-case-inputs | line-closure-inputs | property-derivation-basis ...]
// Reads contracts/<fence>.json and the owner page with `git show <pin>:<path>`, never a working tree.
// Fails on a key whose contract type disagrees with the block value (a string or boolean where a number is wanted).
// Also writes blocks/rc03-case-inputs.ts from two receipt input files (D-28, W-16), each refused unless its sha256 is
// the one every receipt listing it states; blocks/line-closure-inputs.ts the same way from calc/cdr-slip-closure-s2
// (D2-09); and blocks/property-derivation-basis.ts (D2-10, D2-13): the assertion that both table receipts record one
// generating-model source sha256 (R comes from the S1 table's layout), and the γ bound of the S1 generator's own fill.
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
  // assembly-s2 (0c): AR-05's summed inflow and AR-11 V5's stream rate read the two profiles (REL's "only if a key reads it").
  'op01-production-profiles', 'op01-production-profiles-cg',
  // repin-1 (D2-20): the line's sea temperature, op01-site-seabed#seabedTemperatureOperating_K (OE-16).
  'op01-site-seabed',
  // interfaces-rc53 §11 (plan-RC-53, plan-RC-14): the S1 rows, the level tables, CG's nodes and failures, the S2 signals.
  // op01-shutdown-levels-silvia is parked (REL logic-rc53): no module or gate rule reads it; the level actions are the
  // C&E shutdown-level rows.
  'op01-ce', 'op01-shutdown-levels', 'op01-icss-cg', 'op01-signals-s2',
  // trial 2026-12-26: later rows of alarms the code already reads (kernel/logic/live-rows.ts), and the HIPPS node.
  'op01-alarms-s4', 'op01-alarms-meg', 'op01-alarms-s5', 'op01-alarms-s6b', 'op01-icss-s5', 'op01-s-esd-segments-s5', 'op01-icss-s6b',
  // trial 28 Dec 2026: the low-drop limit of every link's flow law (CR-50).
  'op01-operating-equations',
  // 29 Dec 2026: the two ends of HY-4's blend band (CR-42, CR-44).
  'op01-hydraulics-s2',
  // 29 Dec 2026, the simple Silvia: her shutdown and blowdown valves, the holes and relief valves, the fire and gas rows
  // with their votes, and the steps of RC-07 and RC-12.
  'op01-s-esd-segments', 'op01-s-esd-segments-s6b', 'op01-s-relief-blowdown', 'op01-ce-s5', 'op01-ce-s6b', 'op01-fire-and-gas',
  'op01-s-coalescer-stabilisation-s4', 'op01-rc-reference-outputs-s5', 'op01-signals',
  // 29 Dec 2026, part B: the two relays of the cable-loss trip.
  'op01-cg-power',
  // 29 Dec 2026, TS's reading: the valve conflicts' times, the back pressure at the flare valves, and the flare drum's drain valve.
  'op01-scd', 'op01-s-flare', 'op01-s-flare-s5',
  // 30 Dec 2026, the simple blowdown: the hole of the inlet gas line, the vessels' steel, and the settle-out states.
  'op01-s-relief-s5', 'op01-design-basis-s5', 'op01-s-recompression', 'op01-s-export-compressor',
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
export const lineClosureInputsModule = 'line-closure-inputs'
export const propertyDerivationBasisModule = 'property-derivation-basis'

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

/** The text of `file` at the pin, refused unless every receipt in `receipts` lists it once with the same sha256. */
const checkedInput = (repo: string, pin: string, file: string, receipts: ReadonlyArray<string>): { text: string; sha256: string } => {
  const text = gitShow(repo, pin, file)
  const hash = sha256(text)
  for (const receiptPath of receipts) {
    const receipt = JSON.parse(gitShow(repo, pin, receiptPath)) as { inputs?: ReadonlyArray<{ file?: string; path?: string; sha256?: string }> }
    const listed = (receipt.inputs ?? []).filter(entry => (entry.file ?? entry.path) === file)
    if (listed.length !== 1) throw new Error(`${receiptPath}: expected one inputs entry for ${file}, found ${listed.length}`)
    if (listed[0]!.sha256 !== hash) throw new Error(`${file}: sha256 ${hash} differs from ${receiptPath}'s ${listed[0]!.sha256}`)
  }
  return { text, sha256: hash }
}

/** blocks/rc03-case-inputs.ts: refuses a file whose sha256 differs from a receipt's entry, or a key that is absent or
 * not a number; the `pin` meta lets xbuild:check's stale-block rule cover it. */
export const generateRc03CaseInputs = (repo: string, pin: string): string => {
  const sources: Array<{ file: string; sha256: string; receipts: string[] }> = []
  const inputs: Record<string, { value: number; source: string }> = {}
  for (const { file, keys, receipts } of rc03CaseInputFiles) {
    const { text, sha256: hash } = checkedInput(repo, pin, file, receipts)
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

const lineClosureFile = 'calc/cdr-slip-closure-s2/inputs.json'
const lineClosureReceipts = ['calc/cdr-slip-closure-s2/receipt.json'] as const

/** blocks/line-closure-inputs.ts (D2-09, CR-38): the line's runtime constants from the slip-closure receipt's inputs,
 * refused unless the file's sha256 is its receipt's, and each value present with the shape the interface fixes. */
export const generateLineClosureInputs = (repo: string, pin: string): string => {
  const { text, sha256: hash } = checkedInput(repo, pin, lineClosureFile, lineClosureReceipts)
  const raw = JSON.parse(text) as Record<string, { value?: unknown }>
  const sources: Record<string, string> = {}
  const read = (key: string): unknown => {
    if (!(key in raw) || raw[key]!.value === undefined) throw new Error(`${lineClosureFile}#${key}: absent at ${pin}`)
    sources[key] = `${lineClosureFile}#${key}`
    return raw[key]!.value
  }
  const num = (key: string): number => {
    const value = read(key)
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${lineClosureFile}#${key}: not a finite number at ${pin}`)
    return value
  }
  const grid = (key: string): [number, number, number] => {
    const value = read(key)
    if (!Array.isArray(value) || value.length !== 3 || !value.every(v => typeof v === 'number' && Number.isFinite(v))) throw new Error(`${lineClosureFile}#${key}: not [min, max, nodes] at ${pin}`) // xbuild:literal grid triple length
    return value as [number, number, number]
  }
  const cellKeys = ['spoolCarlGustaf', 'riserCarlGustaf', 'seabed', 'riserSilvia', 'spoolSilvia'] as const
  const cellsRaw = read('cells') as Record<string, unknown>
  const cells = Object.fromEntries(cellKeys.map(key => {
    const value = cellsRaw?.[key]
    if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${lineClosureFile}#cells.${key}: not a positive integer at ${pin}`)
    return [key, value as number]
  }))
  if (Object.keys(cellsRaw).length !== cellKeys.length) throw new Error(`${lineClosureFile}#cells: keys ${Object.keys(cellsRaw).join(', ')}, expected ${cellKeys.join(', ')}`)
  const inputs = {
    cells,
    topsidesSpool_m: { carlGustaf: num('topsidesSpoolCarlGustaf_m'), silvia: num('topsidesSpoolSilvia_m') },
    nicklin: { C0: num('nicklinC0'), driftCoefficient: num('nicklinDriftCoefficient') },
    andritsosHanratty: { factor: num('andritsosHanrattyFactor'), transition_m_per_s: num('andritsosHanrattyTransition_m_per_s'), gasDensityAtm_kg_per_m3: num('andritsosHanrattyGasDensityAtm_kg_per_m3') },
    nearHorizontalSine: num('nearHorizontalSine'),
    tableHoldup: grid('tableHoldup'),
    tableMixtureFlux_m_per_s: grid('tableMixtureFlux_m_per_s'),
    holdupFloorForDivision: num('holdupFloorForDivision'),
    steadyPreIntegration_s: num('steadyPreIntegration_s'),
    sha256: hash,
  }
  return [
    `// Generated by tools/generate-blocks.ts from petroKB ${pin}:${lineClosureFile}. Do not edit; regenerate in a repin unit.`,
    `// The line's runtime constants (D2-09, follows D-28): HY-6/HY-7 constants, the HY-7 (a) table grid and taper floor,`,
    `// the spool lengths, the cell grid and the pre-integration time, checked by the sha256 its receipt lists. CR-38 asks`,
    `// for a block in their place. Grids are [min, max, nodes].`,
    ``,
    `export interface LineClosureInputs {`,
    `  readonly cells: Readonly<Record<${cellKeys.map(key => `'${key}'`).join(' | ')}, number>>`,
    `  readonly topsidesSpool_m: { readonly carlGustaf: number; readonly silvia: number }`,
    `  readonly nicklin: { readonly C0: number; readonly driftCoefficient: number }`,
    `  readonly andritsosHanratty: { readonly factor: number; readonly transition_m_per_s: number; readonly gasDensityAtm_kg_per_m3: number }`,
    `  readonly nearHorizontalSine: number`,
    `  readonly tableHoldup: readonly [number, number, number]`,
    `  readonly tableMixtureFlux_m_per_s: readonly [number, number, number]`,
    `  readonly holdupFloorForDivision: number`,
    `  readonly steadyPreIntegration_s: number`,
    `  /** sha256 of ${lineClosureFile} at the pin (its receipt's). */`,
    `  readonly sha256: string`,
    `}`,
    ``,
    `export const lineClosureInputsMeta = ${JSON.stringify({ pin, sources: [{ file: lineClosureFile, sha256: hash, receipts: [...lineClosureReceipts] }] })}`,
    ``,
    `export const lineClosureInputs: LineClosureInputs = ${JSON.stringify(inputs)}`,
    ``,
    `/** Where each value comes from (file#key). */`,
    `export const lineClosureInputSources: Readonly<Record<string, string>> = ${JSON.stringify(sources)}`,
    ``,
  ].join('\n')
}

const tableReceipts = ['calc/phase-properties-table-s1/receipt.json', 'calc/phase-properties-table-s2/receipt.json'] as const
const generatingModel = 'calc/phase-properties-proof-s1/op01_fluid.py'
const s1Table = 'calc/phase-properties-table-s1/table.json'
const nodeGuard = 'calc/phase-properties-table-s1/node_guard.py'

/** blocks/property-derivation-basis.ts. D2-10 (W2-13): R is read from the S1 table's layout at runtime, never written
 * here; this asserts that both table receipts record the same sha256 of the generating model's source (every entry in
 * `inputs` and `modules`), that it is the file's at the pin, and that the S1 layout carries a finite R. D2-13 (OQ-1):
 * the upper γ bound is the S1 generator's own bound on its derived γ (node_guard.py GAMMA_MAX, the same relation
 * c_v = c_p − T v α_p²/κ_T), read from the file checked by the S1 receipt's sha256. */
export const generatePropertyDerivationBasis = (repo: string, pin: string): string => {
  const modelHash = sha256(gitShow(repo, pin, generatingModel))
  const hashesIn = (receiptPath: string, file: string): string[] => {
    const receipt = JSON.parse(gitShow(repo, pin, receiptPath)) as Record<string, unknown>
    const entries = [...((receipt.inputs ?? []) as Array<Record<string, unknown>>), ...((Array.isArray(receipt.modules) ? receipt.modules : []) as Array<Record<string, unknown>>)]
    return entries.filter(entry => (entry.file ?? entry.path) === file).map(entry => String(entry.sha256))
  }
  for (const receiptPath of tableReceipts) {
    const hashes = hashesIn(receiptPath, generatingModel)
    if (hashes.length === 0) throw new Error(`${receiptPath}: records no sha256 for ${generatingModel} (D2-10)`)
    for (const hash of hashes) if (hash !== modelHash) throw new Error(`${receiptPath}: ${generatingModel} sha256 ${hash} differs from the pin's ${modelHash} (D2-10: both table receipts must record one generating model)`)
  }
  const layout = (JSON.parse(gitShow(repo, pin, s1Table)) as { layout?: { gasConstant_J_per_mol_K?: unknown } }).layout
  if (typeof layout?.gasConstant_J_per_mol_K !== 'number' || !Number.isFinite(layout.gasConstant_J_per_mol_K)) throw new Error(`${s1Table}#layout.gasConstant_J_per_mol_K: absent or not finite at ${pin}`)
  const guardHashes = hashesIn(tableReceipts[0], nodeGuard)
  const guardText = gitShow(repo, pin, nodeGuard)
  if (guardHashes.length === 0 || guardHashes.some(hash => hash !== sha256(guardText))) throw new Error(`${nodeGuard}: sha256 differs from ${tableReceipts[0]}'s entries (${guardHashes.join(', ')})`)
  const gammaMax = /^GAMMA_MAX = ([0-9.eE+-]+)\s*$/m.exec(guardText)?.[1]
  if (gammaMax === undefined || !Number.isFinite(Number(gammaMax))) throw new Error(`${nodeGuard}: no GAMMA_MAX at ${pin}`)
  const basis = {
    gasConstant: { from: `${s1Table}#layout.gasConstant_J_per_mol_K (loadPropertyTable().layout, D-21)`, generatingModel: { file: generatingModel, sha256: modelHash }, receipts: [...tableReceipts] },
    gammaUpperBound: { value: Number(gammaMax), source: `${nodeGuard}#GAMMA_MAX (receipt:phase-properties-table-s1 bounds-gamma, "filled gamma outside [1, 4]")`, sha256: sha256(guardText) },
  }
  return [
    `// Generated by tools/generate-blocks.ts from petroKB ${pin}:${tableReceipts.join(', ')}, ${nodeGuard}. Do not edit; regenerate in a repin unit.`,
    `// D2-10: both table receipts record one generating-model source sha256, so the S2 face takes R from the S1 table's`,
    `// layout (no value is written here). D2-13: the upper bound of the derived γ, the S1 generator's own.`,
    ``,
    `export const propertyDerivationBasisMeta = ${JSON.stringify({ pin, sources: [...tableReceipts.map(file => ({ file })), { file: nodeGuard, sha256: sha256(guardText) }] })}`,
    ``,
    `export const propertyDerivationBasis = ${JSON.stringify(basis)} as const`,
    ``,
  ].join('\n')
}

const generators: Readonly<Record<string, (repo: string, pin: string) => string>> = {
  [rc03CaseInputsModule]: generateRc03CaseInputs,
  [lineClosureInputsModule]: generateLineClosureInputs,
  [propertyDerivationBasisModule]: generatePropertyDerivationBasis,
}

if (import.meta.main) {
  const repo = option('--petrokb')
  const pin = option('--pin')
  const requested = args.filter((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'))
  const fences = requested.length > 0 ? requested : [...pinnedFences, ...Object.keys(generators)]
  const outDir = join(import.meta.dir, '..', 'blocks')
  for (const fence of fences) {
    writeFileSync(join(outDir, `${fence}.ts`), (generators[fence] ?? generateFence)(repo, pin, fence))
    console.log(`blocks/${fence}.ts at ${pin}`)
  }
}
