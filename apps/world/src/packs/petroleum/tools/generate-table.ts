// Codegen (xbuild units `code-property-table` S1 and `codegen` S2, LB): one generated module per property table,
// parameterised by table dir and the block naming its receipt.
//   s1: blocks/phase-properties-table-s1.ts, the table bytes verbatim as a string (kernel/properties/table-reader.ts reads it).
//   s2: blocks/phase-properties-table-s2.ts, pre-shaped (D2-04; tools/shape-table-s2.ts), loaded by blocks/reader.ts#loadShapedTableS2.
// Usage: bun run src/packs/petroleum/tools/generate-table.ts --petrokb <repo> --pin <sha> [s1 | s2 ...]
// Reads calc/<dir>/{table,receipt}.json with `git show <pin>:<path>`, never a working tree. Refuses a table whose sha256
// differs from the receipt's outputs[file=table.json].sha256, and a receipt whose id is not the one <fence>#propertyTableReceipt
// names in the generated block (at the same pin).
// --regenerated <dir>: the table and receipt from a new run of the wiki's own generator on the pages at the pin, read from
// a copy of the tag at <dir>, when the receipt at the pin is stale. The module's header says so.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { op01PropertyMethod } from '../blocks/op01-property-method.ts'
import { op01PropertyMethodS2 } from '../blocks/op01-property-method-s2.ts'
import { shapeTableS2, type ReceiptCellsS2, type TableS2 } from './shape-table-s2.ts'

interface BlockRef { readonly meta: { readonly fence: string; readonly pin: string }; readonly require: (key: 'propertyTableReceipt', need: string) => unknown }
export const propertyTables = {
  s1: { dir: 'calc/phase-properties-table-s1', block: op01PropertyMethod as BlockRef, module: 'phase-properties-table-s1', name: 'phasePropertiesTableS1' },
  s2: { dir: 'calc/phase-properties-table-s2', block: op01PropertyMethodS2 as BlockRef, module: 'phase-properties-table-s2', name: 'phasePropertiesTableS2' },
} as const
type TableKey = keyof typeof propertyTables

interface Receipt {
  readonly id: string
  readonly coveredEntries: ReadonlyArray<string>
  readonly consumedBlocks: ReadonlyArray<{ readonly fence: string; readonly sha256: string }>
  readonly outputs: ReadonlyArray<{ readonly file: string; readonly sha256: string }>
}
/** The value list and its exceptions, copied where the receipt has them (code trial row 1); `notUsed` alone is refused. */
const valueLists = (raw: Record<string, unknown>, path: string): Record<string, unknown> => {
  if (!('usedValues' in raw)) { if ('notUsed' in raw) throw new Error(`${path}: notUsed without usedValues`); return {} }
  return { usedValues: raw.usedValues, notUsed: field(raw, 'notUsed', path) }
}

const gitShowBytes = (repo: string, pin: string, path: string): Uint8Array => {
  const result = Bun.spawnSync(['git', '-C', repo, 'show', `${pin}:${path}`])
  if (result.exitCode !== 0) throw new Error(`git show ${pin}:${path} failed: ${result.stderr.toString()}`)
  return result.stdout
}

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')

const field = <T>(receipt: Record<string, unknown>, key: string, path: string): T => {
  if (!(key in receipt)) throw new Error(`${path}: no ${key}; AR-11 V2/V3 or the shaped table need it`)
  return receipt[key] as T
}

/** The generated module for `key`; throws on a hash or id mismatch. */
export const generateTable = (repo: string, pin: string, key: TableKey, regeneratedDir?: string): string => {
  const { dir, block, module, name } = propertyTables[key]
  const tablePath = `${dir}/table.json`
  const receiptPath = `${dir}/receipt.json`
  if (block.meta.pin !== pin) throw new Error(`blocks/${block.meta.fence}.ts is at ${block.meta.pin}, not ${pin}; regenerate blocks first (${module})`)
  const wantedId = String(block.require('propertyTableReceipt', 'the property table receipt id'))
  const read = (path: string): Uint8Array => (regeneratedDir === undefined ? gitShowBytes(repo, pin, path) : readFileSync(join(regeneratedDir, path)))
  const table = read(tablePath)
  const raw = JSON.parse(new TextDecoder().decode(read(receiptPath))) as Record<string, unknown>
  const receipt: Receipt = {
    id: field(raw, 'id', receiptPath), coveredEntries: field(raw, 'coveredEntries', receiptPath),
    consumedBlocks: field(raw, 'consumedBlocks', receiptPath), outputs: field(raw, 'outputs', receiptPath),
  }
  if (`receipt:${receipt.id}` !== wantedId) throw new Error(`${receiptPath}: id ${receipt.id} is not ${wantedId} (${block.meta.fence}#propertyTableReceipt)`)
  const outputs = receipt.outputs.filter(output => output.file === 'table.json')
  if (outputs.length !== 1) throw new Error(`${receiptPath}: expected one outputs[file=table.json], found ${outputs.length}`)
  const tableSha256 = sha256(table)
  if (tableSha256 !== outputs[0]!.sha256) throw new Error(`${tablePath}: sha256 ${tableSha256} differs from the receipt's ${outputs[0]!.sha256}`)
  const recordData = {
    receiptId: wantedId,
    coveredEntries: receipt.coveredEntries,
    consumedBlocks: receipt.consumedBlocks.map(({ fence, sha256: hash }) => ({ fence, sha256: hash })),
    ...valueLists(raw, receiptPath),
    ...(key === 's2' ? { compositionDomain: field(raw, 'compositionDomain', receiptPath) } : {}),
    tableSha256,
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(table)
  const header = `// Generated by tools/generate-table.ts from ${regeneratedDir === undefined ? `petroKB ${pin}:${receiptPath}` : `a new run of ${dir} on petroKB ${pin}, not the receipt at the pin (stale)`}. Do not edit; regenerate in a repin unit.`
  // `pin` stays: xbuild:check's stale-block rule reads `"pin":"<pin>"` in every generated blocks/ module.
  if (key === 's1') {
    return [
      header,
      `// The receipt fields AR-11 V2 and V3 read, and the bytes of ${tablePath} verbatim (UTF-8) with their sha256.`,
      ``,
      `export const ${name}Meta = ${JSON.stringify({ pin, tablePath, tableSha256 })}`,
      ``,
      `export const ${name}Receipt = ${JSON.stringify(recordData)}`,
      ``,
      `export const ${name}Text = ${JSON.stringify(text)}`,
      ``,
    ].join('\n')
  }
  const source = JSON.parse(text) as TableS2
  const shaped = shapeTableS2(source, raw as unknown as ReceiptCellsS2)
  const meta = {
    pin, tablePath, tableSha256, receiptId: wantedId, payloadSha256: shaped.payloadSha256,
    coordinates: source.coordinates, components: source.components, grid: source.grid,
    saltNode: { index: 0, aqueousNaClMolality_mol_per_kg: source.grid.aqueousNaClMolality_mol_per_kg[0] },
    nodeIndex: 'n = i * grid.temperature_K.length + j (i pressure, j temperature)',
    propFields: shaped.propFields, stableAbsentFlags_count: shaped.stableAbsentFlags_count, nonFiniteRule: source.nonFiniteRule,
    notCarried: 'x and incipient compositions where the gas is present or incipient (lnK against the gas carries them); the table states no gas constant, Cp, Cv or gamma (W2-05)',
  }
  return [
    header,
    `// D2-04: the table pre-shaped (blocks/reader.ts#ShapedFamilyS2) from ${tablePath}, whose sha256 is the receipt's;`,
    `// the payload is checked on load by its own sha256. The receipt fields AR-11 V2 to V4 read are beside it.`,
    `import { loadShapedTableS2, type ShapedFamilyS2 } from './reader.ts'`,
    ``,
    `export const ${name}Meta = ${JSON.stringify(meta)}`,
    ``,
    `export const ${name}Receipt = ${JSON.stringify(recordData)}`,
    ``,
    `const payload = ${JSON.stringify(shaped.payload)}`,
    ``,
    `let cached: ReadonlyArray<ShapedFamilyS2> | undefined`,
    `/** The families in table order, the payload checked against ${name}Meta.payloadSha256 on first load. */`,
    `export const load${name[0]!.toUpperCase()}${name.slice(1)} = (): ReadonlyArray<ShapedFamilyS2> => (cached ??= loadShapedTableS2(${name}Meta.payloadSha256, payload))`,
    ``,
  ].join('\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const option = (flag: string): string => {
    const value = args[args.indexOf(flag) + 1]
    if (!args.includes(flag) || value === undefined) throw new Error(`missing ${flag}`)
    return value
  }
  const pin = option('--pin')
  const requested = args.filter((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--')) as TableKey[]
  for (const key of requested.length > 0 ? requested : (Object.keys(propertyTables) as TableKey[])) {
    if (!(key in propertyTables)) throw new Error(`unknown table ${key}; one of ${Object.keys(propertyTables).join(', ')}`)
    writeFileSync(join(import.meta.dir, '..', 'blocks', `${propertyTables[key].module}.ts`), generateTable(option('--petrokb'), pin, key, args.includes('--regenerated') ? option('--regenerated') : undefined))
    console.log(`blocks/${propertyTables[key].module}.ts at ${pin}`)
  }
}
