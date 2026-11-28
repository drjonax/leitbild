import { workspaceIdSchema } from './ids.ts'

/**
 * The one Workspace that holds the Runs other sites show on their screens
 * (World's `run-ext-…` Runs, started by a screen's own page). The Host creates
 * it at start-up when it is missing and refuses to rename or delete it, so its
 * id is the same on every installation and other sites may name it in their
 * settings.
 */
export const RESERVED_WORKSPACE = Object.freeze({
  id: workspaceIdSchema.parse('ff425285-7069-458c-82f1-da40271b0d35'),
  name: 'External screens',
})
