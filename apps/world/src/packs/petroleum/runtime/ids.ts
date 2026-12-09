// Identities of the petroleum Pack Runtime and its Capabilities, apart from their code so that pack.ts names them
// without loading the runtime (the weather pack's sim/constants.ts pattern).
import type { AdapterId } from '../../../core/model/index.ts'

export const petroleumRuntimeId = 'petroleum.local'
export const petroleumAdapterId = 'adapter:petroleum.local' as AdapterId
export const petroleumRuntimeVersion = '1.0.0'

export const setLoopSetPointCommandId = 'world.petroleum.set-loop-set-point'
export const platformStateQueryId = 'world.petroleum.platform-state'
export const petroleumObservationIds = {
  declarations: 'world.petroleum.observation.declarations',
  read: 'world.petroleum.observation.read',
} as const

/** The alarms the S1 skeleton carries: one PAH on the held HP separator pressure (xbuild 2026-12-09-s1 plan, logic row).
 * An id, not a value: its limit, priority and volume are read from op01-alarms and op01-design-basis by the kernel. */
export const skeletonAlarmIds: ReadonlyArray<string> = ['OP01.S.ALM.20VA001-PAH']
