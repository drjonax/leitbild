// Reads petroleum observables at the platform's kernel time. A pressure takes the priority of the most urgent active
// alarm on it and names that alarm as the threshold it is past; an active alarm takes its own priority.
import { priorityLevels, refObjectId } from '../../../core/model/alerts.ts'
import type { Priority } from '../../../core/model/index.ts'
import { defineObservationCapability, observationShapes } from '../../../core/observation/capabilities.ts'
import type { Observation } from '../../../core/observation/model.ts'
import { petroleumObservationIds } from '../runtime/ids.ts'
import type { PlatformState } from '../runtime/projection.ts'
import { alarmDisplayPriority, alarmRef, platformStateOf, pressureRef, setPointRef, type PlatformStates } from './declarations.ts'

const worst = (priorities: ReadonlyArray<Priority>): Priority =>
  priorities.reduce<Priority>((most, next) => (priorityLevels.indexOf(next) > priorityLevels.indexOf(most) ? next : most), 'none')

const stamp = (state: PlatformState) => ({ quality: 'good' as const, at: state.simulationTime, clock: 'simulation' as const })

/** Every observation a platform declares, in lead order: active alarms, then pressures, set points and quiet alarms. */
const observationsOf = (state: PlatformState): ReadonlyArray<Observation> => {
  const { objectId } = state
  const alarms = state.alarms.map((alarm): Observation => ({
    ref: alarmRef(objectId, alarm.alarmId), value: alarm.active, ...stamp(state),
    priority: alarm.active ? alarmDisplayPriority(alarm.priority) : 'none',
    ...(alarm.since === undefined ? {} : { since: { at: alarm.since, clock: 'simulation' as const } }),
  }))
  const pressures = Object.entries(state.pressures_Pa).map(([volumeId, value]): Observation => {
    const active = state.alarms.filter(alarm => alarm.volumeId === volumeId && alarm.active)
    const priority = worst(active.map(alarm => alarmDisplayPriority(alarm.priority)))
    const past = active.find(alarm => alarmDisplayPriority(alarm.priority) === priority)
    return { ref: pressureRef(objectId, volumeId), value, ...stamp(state), priority, ...(past === undefined ? {} : { past: past.alarmId }) }
  })
  const setPoints = state.loops.map((loop): Observation => ({ ref: setPointRef(objectId, loop.loopTag), value: state.setPoints_Pa[loop.loopTag]!, ...stamp(state), priority: 'none' }))
  return [...alarms.filter(entry => entry.value === true), ...pressures, ...setPoints, ...alarms.filter(entry => entry.value !== true)]
}

export const petroleumObservationRead = {
  capability: defineObservationCapability('read', {
    id: petroleumObservationIds.read, title: 'Read petroleum observations', description: 'World-internal: platform pressures, set points and alarms by ref, and a platform\'s lead values.',
  }),
  answer: (rawInput: unknown, states: PlatformStates) => {
    const input = observationShapes.read.input.parse(rawInput)
    const byObject = new Map<string, ReadonlyArray<Observation>>()
    const of = (objectId: string): ReadonlyArray<Observation> => {
      const known = byObject.get(objectId)
      if (known !== undefined) return known
      const state = states(objectId)
      const read = state === undefined ? [] : observationsOf(state)
      byObject.set(objectId, read)
      return read
    }
    const answers = input.refs.map(ref => ({ ref, observation: of(refObjectId(ref)).find(entry => entry.ref === ref) }))
    const observations = answers.flatMap(answer => answer.observation ?? [])
    const led = input.lead === undefined ? undefined : of(platformStateOf(states, input.lead.objectId).objectId).slice(0, input.lead.count)
    const asked = new Set(observations.map(observation => observation.ref))
    return {
      observations: [...observations, ...(led ?? []).filter(observation => !asked.has(observation.ref))],
      unknown: answers.filter(answer => answer.observation === undefined).map(answer => answer.ref),
      ...(led === undefined ? {} : { lead: led.map(observation => observation.ref) }),
    }
  },
}
