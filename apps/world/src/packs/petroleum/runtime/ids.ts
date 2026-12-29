// Identities of the petroleum Pack Runtime and its Capabilities, apart from their code so that pack.ts names them
// without loading the runtime (the weather pack's sim/constants.ts pattern).
import type { AdapterId } from '../../../core/model/index.ts'

export const petroleumRuntimeId = 'petroleum.local'
export const petroleumAdapterId = 'adapter:petroleum.local' as AdapterId
export const petroleumRuntimeVersion = '2.0.0'

export const setLoopSetPointCommandId = 'world.petroleum.set-loop-set-point'
export const setLoopModeCommandId = 'world.petroleum.set-loop-mode'
export const setValveCommandId = 'world.petroleum.set-valve'
export const setOpeningCommandId = 'world.petroleum.set-opening'
export const setDriveCommandId = 'world.petroleum.set-drive'
export const resetShutdownCommandId = 'world.petroleum.reset-shutdown'
export const pressButtonCommandId = 'world.petroleum.press-button'
export const injectFaultCommandId = 'world.petroleum.inject-fault'
export const removeFaultCommandId = 'world.petroleum.remove-fault'
export const acknowledgeAlarmCommandId = 'world.petroleum.acknowledge-alarm'
export const platformStateQueryId = 'world.petroleum.platform-state'
export const streamFlowsQueryId = 'world.petroleum.stream-flows'
export const fieldClosureQueryId = 'world.petroleum.field-closure'
export const petroleumObservationIds = {
  declarations: 'world.petroleum.observation.declarations',
  read: 'world.petroleum.observation.read',
} as const
