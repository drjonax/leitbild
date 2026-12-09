import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { processPlantDefinitionSchema } from '../../src/packs/process-plant/config.ts'
import { plantFiles, plantLibraryFiles } from '../../src/packs/process-plant/library.ts'
import { readRecordEnvironment } from '../../src/packs/process-plant/read-record.ts'
import { builtinScenarioDefinitions } from '../../src/scenarios/definitions.ts'

// The process-plant Pack's generated plant components and read records (src/packs/process-plant/library.ts).
//   bun scripts/process-plant/plant-library.ts             write them under src/packs/process-plant/{library,read-records}
//   bun scripts/process-plant/plant-library.ts --check     exit 1, naming each file, where a committed file differs
//   bun scripts/process-plant/plant-library.ts --describe '<Plant definition JSON>'   print that Plant's files as JSON
// It runs itself again with tail calls off, which the read record needs (read-record.ts).

const missing = Object.entries(readRecordEnvironment).filter(([name, value]) => process.env[name] !== value)
if (missing.length > 0) {
  const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], { env: { ...process.env, ...readRecordEnvironment }, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' })
  process.exit(await child.exited)
}

const pack = join(import.meta.dir, '../../src/packs/process-plant')
const [mode, argument] = process.argv.slice(2)
if (mode === '--describe') {
  if (argument === undefined) throw new Error('--describe takes a Plant definition as JSON')
  process.stdout.write(`${JSON.stringify(Object.fromEntries(plantFiles(processPlantDefinitionSchema.parse(JSON.parse(argument)))))}\n`)
  process.exit(0)
}
if (mode !== undefined && mode !== '--check') throw new Error(`unknown option ${mode}; use --check or --describe`)

const files = await plantLibraryFiles(builtinScenarioDefinitions)
const committed = [...new Bun.Glob('{library,read-records}/**/*').scanSync({ cwd: pack, onlyFiles: true })].sort()
const stale = [...new Set([...committed, ...files.keys()])].filter(path => !existsSync(join(pack, path)) || files.get(path) !== readFileSync(join(pack, path), 'utf8')).sort()
if (mode === '--check') {
  for (const path of stale) console.log(`${files.has(path) ? (committed.includes(path) ? 'differs' : 'missing') : 'not generated'}: src/packs/process-plant/${path}`)
  if (stale.length > 0) console.log(`${stale.length} generated plant file(s) differ from a fresh generation; run: bun scripts/process-plant/plant-library.ts (in apps/world)`)
  process.exit(stale.length > 0 ? 1 : 0)
}
for (const path of stale) {
  const at = join(pack, path)
  const text = files.get(path)
  if (text === undefined) rmSync(at)
  else {
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, text)
  }
}
console.log(`${files.size} generated plant files; ${stale.length} written or removed`)
