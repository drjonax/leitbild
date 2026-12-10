import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { processPlantDefinitionSchema, type ProcessPlantDefinition } from '../../src/packs/process-plant/config.ts'
import { builtinPlantDefinitions, plantFiles, plantFolder, plantLibraryFiles } from '../../src/packs/process-plant/library.ts'
import { processPlantReadRecord, readRecordFullText } from '../../src/packs/process-plant/read-record.ts'
import { kindDefaultsFile } from '../../src/packs/process-plant/runtime/kind-defaults.ts'
import { builtinScenarioDefinitions } from '../../src/scenarios/definitions.ts'

// The process-plant Pack's generated plant components and read records (src/packs/process-plant/library.ts).
//   bun scripts/process-plant/plant-library.ts             write them under src/packs/process-plant/{library,read-records}
//   bun scripts/process-plant/plant-library.ts --check     exit 1, naming each file, where a committed file differs
//   bun scripts/process-plant/plant-library.ts --describe '<Plant definition JSON>'   print that Plant's files as JSON
//   bun scripts/process-plant/plant-library.ts --record <plant folder | Plant definition JSON>
//       print the full read record: every row as found, each site with its line

const pack = join(import.meta.dir, '../../src/packs/process-plant')
const [mode, argument] = process.argv.slice(2)
const definitionOf = (text: string): ProcessPlantDefinition => processPlantDefinitionSchema.parse(JSON.parse(text))

if (mode === '--describe') {
  if (argument === undefined) throw new Error('--describe takes a Plant definition as JSON')
  await Bun.write(Bun.stdout, `${JSON.stringify(Object.fromEntries(plantFiles(definitionOf(argument))))}\n`)
  process.exit(0)
}
if (mode === '--record') {
  if (argument === undefined) throw new Error('--record takes the folder of a bundled Plant or a Plant definition as JSON')
  const given = argument.trimStart().startsWith('{')
  for (const definition of given ? [definitionOf(argument)] : builtinPlantDefinitions(builtinScenarioDefinitions)) {
    const record = processPlantReadRecord(definition)
    if (given || plantFolder(record, definition) === argument) {
      await Bun.write(Bun.stdout, readRecordFullText(record))
      process.exit(0)
    }
  }
  throw new Error(`no bundled Plant has the folder ${argument}`)
}
if (mode !== undefined && mode !== '--check') throw new Error(`unknown option ${mode}; use --check, --describe or --record`)

const files = plantLibraryFiles(builtinScenarioDefinitions)
// A kind's defaults file is written by hand (step 8): the solver reads it; it is not generated.
const committed = [...new Bun.Glob('{library,read-records}/**/*').scanSync({ cwd: pack, onlyFiles: true })].filter(path => !path.endsWith(`/${kindDefaultsFile}`)).sort()
const stale = [...new Set([...committed, ...files.keys()])].filter(path => !existsSync(join(pack, path)) || files.get(path) !== readFileSync(join(pack, path), 'utf8')).sort()
if (mode === '--check') {
  for (const path of stale) console.log(`${files.has(path) ? (committed.includes(path) ? 'differs' : 'missing') : 'not generated'}: src/packs/process-plant/${path}`)
  if (stale.length > 0) console.log(`${stale.length} generated plant file(s) differ from a fresh generation; run: bun scripts/process-plant/plant-library.ts (in apps/world)`)
  process.exit(stale.length > 0 ? 1 : 0)
}
for (const path of stale) {
  const at = join(pack, path)
  const text = files.get(path)
  if (text !== undefined) {
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, text)
  } else {
    rmSync(at)
    if (readdirSync(dirname(at)).length === 0) rmdirSync(dirname(at))
  }
}
console.log(`${files.size} generated plant files; ${stale.length} written or removed`)
