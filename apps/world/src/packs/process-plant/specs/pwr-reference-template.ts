import rawPwrReferenceTemplate from './pwr-reference-template.graph.json'
import { plantGraphSpecSchema } from '../graph/index.ts'
import { referenceSetpoints, statedIdMatches, type StatedValues } from './reference-setpoints.ts'

// A link variable the template leaves unlabelled is named, the same way for
// every link, by what operators call the link's two ends and what the
// variable measures: "Safety Accumulator A to cold leg A boron concentration",
// never by the link's id. An end at a reactor loop leg is named by the leg,
// any other by its component's label (not its presentation short label, which
// is no part of the Plant's identity).

const measuredBy: Readonly<Record<string, string>> = {
  flowKgPerS: 'flow',
  temperatureC: 'temperature',
  pressureMPa: 'pressure',
  pressureDropMPa: 'pressure drop',
  'leak.areaFraction': 'leak area',
  leakFlowKgPerS: 'leak flow',
  // The reference PWR's coolant solute is its boron.
  soluteConcentrationPpm: 'boron concentration',
}

const loopLegPort = /^(hot|cold)Leg([A-Z])$/u

interface RawTemplate {
  readonly components: ReadonlyArray<{ readonly id: string; readonly label?: string }>
  readonly connections: ReadonlyArray<{ readonly id: string; readonly from: string; readonly to: string; readonly variables?: ReadonlyArray<{ readonly path: string; readonly label?: string }> }>
}

const endName = (template: RawTemplate, ref: string, linkId: string): string => {
  const separator = ref.lastIndexOf('.')
  const leg = loopLegPort.exec(ref.slice(separator + 1))
  if (leg !== null) return `${leg[1]} leg ${leg[2]}`
  const label = template.components.find(component => component.id === ref.slice(0, separator))?.label
  if (label === undefined) throw new Error(`PWR template link ${linkId} ends at ${ref}, which names no labelled component`)
  return label
}

const withGeneratedLinkLabels = (template: RawTemplate): RawTemplate => ({
  ...template,
  connections: template.connections.map(connection => ({
    ...connection,
    variables: (connection.variables ?? []).map(variable => {
      if (variable.label !== undefined) return variable
      const measured = measuredBy[variable.path]
      if (measured === undefined) throw new Error(`PWR template link ${connection.id} variable ${variable.path} has no label and no generated one`)
      const name = `${endName(template, connection.from, connection.id)} to ${endName(template, connection.to, connection.id)} ${measured}`
      return { ...variable, label: `${name.charAt(0).toUpperCase()}${name.slice(1)}` }
    }),
  })),
})

/**
 * The stated values a template's components read (reference-setpoints.ts), filled into their parameters at the dotted
 * key the address names (`controller.setpoint` inside a valve's controller). A value is stated in one place: a template
 * that states one of them as well is refused, and so is an address that names no component of the template, or a key
 * whose enclosing object the template does not have.
 */
export const withStatedComponentValues = <T extends RawTemplate>(template: T, stated: StatedValues): T => {
  const components = template.components.map(component => ({ ...component, parameters: structuredClone((component as { parameters?: Record<string, unknown> }).parameters ?? {}) }))
  for (const [name, entry] of Object.entries(stated.values)) for (const address of entry.at) {
    if (address.owner !== 'component') continue
    const named = components.filter(component => statedIdMatches(address.id, component.id))
    if (named.length === 0) throw new Error(`stated value ${name}: no template component is ${address.id}`)
    const steps = address.key.split('.'), last = steps.pop()!
    for (const component of named) {
      const holder = steps.reduce<unknown>((at, step) => at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[step] : undefined, component.parameters)
      if (holder === null || typeof holder !== 'object') throw new Error(`stated value ${name}: template component ${component.id} has no ${steps.join('.')} to hold ${last}`)
      if (last in holder) throw new Error(`stated value ${name}: the template states ${component.id}.${address.key} as well; state it once, in reference-setpoints.ts`)
      ;(holder as Record<string, unknown>)[last] = entry.value
    }
  }
  return { ...template, components }
}

export const pwrReferenceTemplate = plantGraphSpecSchema.parse(withGeneratedLinkLabels(withStatedComponentValues(rawPwrReferenceTemplate as RawTemplate, referenceSetpoints)))
