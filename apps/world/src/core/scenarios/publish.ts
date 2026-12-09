import { z } from 'zod'
import type { WorldPack } from '../packs/protocol.ts'
import type { ScenarioDefinition } from './definition.ts'

/**
 * The Definition as it is stored: each Pack configuration through its Pack's
 * `publishScenarioConfig`, refusals at their path in the Definition. A Pack
 * without the hook, or one not installed (compile refuses it), keeps its
 * configuration as written.
 */
export const publishScenarioDefinition = (source: ScenarioDefinition, packs: ReadonlyMap<string, WorldPack>): ScenarioDefinition => ({
  ...source,
  packs: source.packs.map((selection, index) => {
    const publish = packs.get(selection.id)?.publishScenarioConfig
    if (publish === undefined) return selection
    try {
      const config = publish(selection.config)
      return config === selection.config ? selection : { ...selection, config }
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error
      throw new z.ZodError(error.issues.map(issue => ({ ...issue, path: ['packs', index, 'config', ...issue.path] })))
    }
  }),
})
