// The process-plant modules no browser page may load: the plant models and
// their graph (plant-definitions.ts, specs/, assembly/), the compiler, the
// solver and its engines (engine/, runtime/, operating-point.ts) and the
// runtime adapter (sim/, runtime-instance.ts). They run on the server; a page
// reads a Plant through its Capabilities. Before 3 Dec 2026 every unit display
// loaded them, 776 kB, through one import of three small helpers
// (operations/control-settings.ts now holds them).
// process-plant-ui-boundary.test.ts walks the sources from each page's entry,
// built-ui-scan.test.ts the chunks each built page loads.

const runtimeModules: ReadonlyArray<string> = [
  'plant-definitions.ts', 'plant-compiler.ts', 'runtime-instance.ts', 'operating-point.ts',
  'specs/', 'assembly/', 'engine/', 'runtime/', 'sim/',
].map(path => `packs/process-plant/${path}`)

/** Leaves under those folders a page may load, each importing nothing of the runtime at run time. */
export const pageLeaves: ReadonlyMap<string, string> = new Map([
  ['packs/process-plant/runtime/variable-validation.ts', 'checks a value against its declared type, unit and range; imports types only'],
  ['packs/process-plant/sim/constants.ts', 'the adapter id, a constant the Pack view names'],
])

/** Whether a module, by its path under `apps/world/src`, is one no page may load. */
export const isPlantRuntimeModule = (path: string): boolean =>
  !pageLeaves.has(path) && runtimeModules.some(module => module.endsWith('/') ? path.startsWith(module) : path === module)
