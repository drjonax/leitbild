import type { Workspace } from '@leitbild/contracts'
import type { WorkspaceHost } from './host.ts'

/** The wait before attempt `attempt` (from 2): 1 s, doubling, at most 30 s. */
export const reservedRetryDelayMs = (attempt: number): number => Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt - 2))

/**
 * At start-up the Modules may still be starting, so the reserved Workspace is
 * ensured again, with growing waits, until every Module has it ready. Each
 * failed attempt is said once in the log. Resolves with the ready Workspace,
 * or with null when `stopped` turns true first.
 */
export const keepReservedWorkspace = async (config: {
  readonly host: Pick<WorkspaceHost, 'ensureReserved'>
  readonly sleep?: (ms: number) => Promise<void>
  readonly stopped?: () => boolean
  readonly log?: (message: string) => void
}): Promise<Workspace | null> => {
  const sleep = config.sleep ?? (ms => Bun.sleep(ms))
  const log = config.log ?? (message => console.warn(message))
  for (let attempt = 1; ; attempt++) {
    if (config.stopped?.() === true) return null
    if (attempt > 1) await sleep(reservedRetryDelayMs(attempt))
    if (config.stopped?.() === true) return null
    try {
      const workspace = await config.host.ensureReserved()
      const waiting = workspace.modules.filter(item => item.status !== 'ready')
      if (waiting.length === 0) return workspace
      log(`Reserved Workspace not ready yet (attempt ${attempt}): ${waiting.map(item => `${item.moduleId} ${item.status}`).join(', ')}`)
    } catch (error) {
      log(`Reserved Workspace could not be ensured (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
