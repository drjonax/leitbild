import type { z } from 'zod'
import type {
  CompiledComponent,
  CompiledProcessLink,
  CompiledPlantGraph,
  CompiledPort,
  CompiledVariable,
  ComponentVariableBindingOverride,
  ComponentVariableDescriptor,
  ComponentDefinition,
  ComponentId,
  ComponentKind,
  ConnectionKind,
  ConnectionService,
  ConnectionId,
  LocalVariablePath,
  PlantGraphSpec,
  PortDefinition,
  PortName,
  PortRef,
  ProcessLinkVariableDescriptor,
  ProcessSignalBinding,
  ProcessSignalTagId,
  VariableDescriptor,
  VariablePath,
} from './model.ts'
// The compiler runs on the server only: no page reaches it (graph/index.ts does not export it), so it may read the plant library.
import { libraryParameterNumber } from '../runtime/component-helpers.ts'
import { linkVariableSemanticsFor, validateProcessLinkContracts } from './link-contracts.ts'
import { connectionKindSchema, deriveProcessVariableCapabilities, plantGraphSpecSchema } from './model.ts'
import { valvePositionController, operatorControllerBindings } from './valve-controller.ts'
import {
  readingAccepts,
  type CompiledComponentSemantics,
  type CompiledEnergyRole,
  type CompiledInsertion,
  type CompiledStateAspect,
  type ComponentSemantics,
  type InsertionDeclaration,
  type ProgramDeclaration,
  type StateAspectDeclaration,
  type WiderRangeDeclaration,
} from './semantics.ts'

interface ResolvedPortRef {
  readonly componentId: ComponentId
  readonly portName: string
}

const connectionKinds: ReadonlyArray<ConnectionKind> = connectionKindSchema.options

const emptyLinksByKind = (): Record<ConnectionKind, number[]> => {
  const entries = connectionKinds.map((kind): readonly [ConnectionKind, number[]] => [kind, []])
  return Object.fromEntries(entries) as Record<ConnectionKind, number[]>
}

const parsePortRef = (ref: PortRef): ResolvedPortRef => {
  const separatorIndex = ref.lastIndexOf('.')
  if (separatorIndex < 1 || separatorIndex === ref.length - 1) throw new Error(`invalid port ref: ${ref}`)
  return {
    componentId: ref.slice(0, separatorIndex) as ComponentId,
    portName: ref.slice(separatorIndex + 1),
  }
}

const assertUnique = <T>(items: ReadonlyArray<T>, keyFor: (item: T) => string, label: string): void => {
  const seen = new Set<string>()
  for (const item of items) {
    const key = keyFor(item)
    if (seen.has(key)) throw new Error(`duplicate ${label}: ${key}`)
    seen.add(key)
  }
}

const assertUniqueDefined = <T>(items: ReadonlyArray<T>, keyFor: (item: T) => string | undefined, label: string): void => {
  const seen = new Set<string>()
  for (const item of items) {
    const key = keyFor(item)
    if (key === undefined) continue
    if (seen.has(key)) throw new Error(`duplicate ${label}: ${key}`)
    seen.add(key)
  }
}

const parseWithContext = <T>(schema: z.ZodType<T>, input: unknown, context: string): T => {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  throw new Error(`${context}: ${result.error.issues.map(issue => `${issue.path.join('.') || '<root>'} ${issue.message}`).join('; ')}`)
}

const compilePorts = (componentId: ComponentId, definition: ComponentDefinition): Readonly<Record<string, CompiledPort>> =>
  Object.fromEntries(Object.entries(definition.ports).map(([name, port], index) => {
    if (port.demand !== undefined) {
      const variable = definition.variables.find(candidate => String(candidate.path) === port.demand)
      const supply = port.kind === 'electricalAc' && port.direction === 'in' && port.circuit === undefined
      if (!supply || variable?.quantity !== 'power' || variable.writable) throw new Error(`component ${componentId} port ${name}: demand ${port.demand} must be a solved power drawn through a power supply port`)
    }
    return [
      name,
      {
        index,
        name: name as PortName,
        kind: port.kind,
        direction: port.direction,
        ...(port.circuit === undefined ? {} : { circuit: port.circuit }),
        ...(port.demand === undefined ? {} : { demand: port.demand as LocalVariablePath }),
      },
    ]
  }))

const resolveComponentPorts = (
  componentId: ComponentId,
  definition: ComponentDefinition,
  component: PlantGraphSpec['components'][number],
  parameters: unknown,
): Readonly<Record<string, PortDefinition>> => {
  const additionalPorts = definition.resolveAdditionalPorts?.({ component, parameters }) ?? {}
  const ports = { ...definition.ports }
  for (const [name, port] of Object.entries(additionalPorts)) {
    const existing = ports[name]
    if (existing !== undefined) {
      if (existing.kind !== port.kind || existing.direction !== port.direction) {
        throw new Error(`component ${componentId} additional port conflicts with static port: ${name}`)
      }
      continue
    }
    ports[name] = port
  }
  return ports
}

const compatiblePortKinds = (from: PortDefinition, to: PortDefinition): boolean => {
  if (from.kind === to.kind) return true
  if (from.kind === 'hydraulicThermal' && (to.kind === 'hydraulic' || to.kind === 'thermal')) return true
  if (to.kind === 'hydraulicThermal' && (from.kind === 'hydraulic' || from.kind === 'thermal')) return true
  return false
}

const directionAllowsConnection = (from: PortDefinition, to: PortDefinition): boolean => {
  const fromCanSend = from.direction === 'out' || from.direction === 'bidirectional'
  const toCanReceive = to.direction === 'in' || to.direction === 'bidirectional'
  return fromCanSend && toCanReceive
}

const inferConnectionKind = (from: PortDefinition, to: PortDefinition): ConnectionKind => {
  if (!compatiblePortKinds(from, to)) throw new Error(`cannot infer link kind for incompatible port kinds ${from.kind} -> ${to.kind}`)
  if (from.kind === 'electricalAc' && to.kind === 'electricalAc') return 'electricalPower'
  if (from.kind === 'mechanicalShaft' && to.kind === 'mechanicalShaft') return 'mechanicalTorque'
  if (from.kind === 'controlSignal' && to.kind === 'controlSignal') return 'controlSignal'
  if (from.kind === 'logicSignal' && to.kind === 'logicSignal') return 'logicSignal'
  if (from.kind === 'thermal' || to.kind === 'thermal') return 'thermalContact'
  return 'fluidFlow'
}

const resolveDefinition = (
  registry: ReadonlyMap<ComponentKind, ComponentDefinition>,
  kind: ComponentKind,
): ComponentDefinition => {
  const definition = registry.get(kind)
  if (!definition) throw new Error(`unknown process plant component kind: ${kind}`)
  return definition
}

const variablePathFor = (componentId: ComponentId, localPath: LocalVariablePath): VariablePath =>
  `${componentId}.${localPath}` as VariablePath

const processLinkVariablePathFor = (connectionId: ConnectionId, localPath: LocalVariablePath): VariablePath =>
  `${connectionId}.${localPath}` as VariablePath

// Every power line solves whether it carries power, from the equipment that
// feeds it, so no reader has to infer a line's state from its ends.
const electricalLinkVariables = (
  connection: PlantGraphSpec['connections'][number],
  fromLabel: string,
  toLabel: string,
): ReadonlyArray<ProcessLinkVariableDescriptor> => connection.connectionKind !== 'electricalPower' ? [] : [{
  path: 'energized' as LocalVariablePath,
  label: `${fromLabel} to ${toLabel} energized`,
  kind: 'derived',
  discipline: 'electrical',
  writable: false,
  publish: 'telemetry',
  quantity: 'boolean',
  unit: 'boolean',
  initialValue: false,
}]

const assertComponentVariableOverridesValid = (
  componentId: ComponentId,
  variables: ReadonlyArray<ComponentVariableDescriptor>,
  overrides: ReadonlyArray<ComponentVariableBindingOverride>,
): void => {
  assertUnique(overrides, override => override.path, `component ${componentId} variable metadata path`)
  const definitionPaths = new Set(variables.map(variable => variable.path))
  for (const override of overrides) {
    if (!definitionPaths.has(override.path)) {
      throw new Error(`component ${componentId} variable metadata references unknown local variable: ${override.path}`)
    }
  }
}

const applyComponentVariableOverride = (
  variable: VariableDescriptor,
  override: ComponentVariableBindingOverride | undefined,
): VariableDescriptor => {
  if (override === undefined) return variable
  const { path: _path, ...metadata } = override
  return {
    ...variable,
    ...metadata,
  }
}

type VariableResolver = (local: LocalVariablePath) => VariableDescriptor

// A component's variables by local path. A name it does not have is an error
// of the semantics that name it, named by its local path on the component
// itself and by its full path on another.
const variablesOf = (context: string, holder: Pick<CompiledComponent, 'id' | 'variables'>, named: 'local' | 'path' = 'local'): VariableResolver => {
  const byPath = new Map(holder.variables.map(variable => [String(variable.path), variable]))
  return local => {
    const path = variablePathFor(holder.id, local)
    const variable = byPath.get(path)
    if (variable === undefined) throw new Error(`${context} names unknown variable ${named === 'local' ? local : path}`)
    return variable
  }
}

// An aspect's state must be solved (or an outside boundary) and readable as
// it is read; its command and isolation input are the component's own.
const compileAspect = (context: string, declaration: StateAspectDeclaration, own: VariableResolver, stateOf: VariableResolver): CompiledStateAspect => {
  const state = declaration.state
  const stateVariable = state === undefined ? undefined : stateOf(state.variable)
  if (state !== undefined && stateVariable !== undefined) {
    if (stateVariable.writable && stateVariable.actuation !== 'boundary') throw new Error(`${context}: ${declaration.aspect} state ${state.variable} is writable, so it would draw a demand as the state`)
    if (!readingAccepts(state.reading, stateVariable)) throw new Error(`${context}: ${declaration.aspect} state ${state.variable} (${stateVariable.quantity}) cannot be read as ${state.reading}`)
    if (state.reading === 'closedWhileTrue' && declaration.aspect !== 'position') throw new Error(`${context}: only a position reads closed while true, not ${declaration.aspect}`)
  }
  const command = declaration.command === undefined ? undefined : own(declaration.command)
  if (command !== undefined && (!command.writable || command.actuation !== 'command')) throw new Error(`${context}: ${declaration.aspect} command ${declaration.command} is not a writable command`)
  const isolation = declaration.isolation === undefined ? undefined : own(declaration.isolation)
  if (isolation !== undefined) {
    if (declaration.aspect !== 'position') throw new Error(`${context}: only a position is driven shut by an isolation input, not ${declaration.aspect}`)
    if (!isolation.writable || isolation.actuation !== 'command' || isolation.quantity !== 'boolean') throw new Error(`${context}: position isolation ${declaration.isolation} is not a writable boolean command`)
  }
  // A travel time says how long a state takes to follow a command: it needs both, and is a duration.
  const travel = declaration.travel
  if (travel !== undefined) {
    if (command === undefined || state === undefined) throw new Error(`${context}: ${declaration.aspect} declares a travel time but no command and state to follow it`)
    if (![travel.onS, travel.offS].every(seconds => Number.isFinite(seconds) && seconds >= 0)) throw new Error(`${context}: ${declaration.aspect} travel times must be finite and not negative`)
  }
  return {
    aspect: declaration.aspect,
    ...(state === undefined || stateVariable === undefined ? {} : { state: { path: stateVariable.path, reading: state.reading } }),
    ...(command === undefined ? {} : { command: command.path }),
    ...(isolation === undefined ? {} : { isolation: isolation.path }),
    ...(travel === undefined ? {} : { travel }),
  }
}

// Two instruments read one quantity as solved values with declared spans: in
// the same unit where the wider reads at the end of the first's span, in any
// where a solved flag says when it reads. Each reading has one wider range at
// most, and following them never comes back to a reading.
const compileWiderRanges = (
  context: string,
  declarations: ReadonlyArray<WiderRangeDeclaration>,
  resolve: VariableResolver,
): CompiledComponentSemantics['widerRanges'] => {
  const compiled = declarations.map(range => {
    const reading = resolve(range.reading as LocalVariablePath)
    const wider = resolve(range.wider as LocalVariablePath)
    if (reading.writable || wider.writable) throw new Error(`${context}: ${range.reading} and its wider range ${range.wider} must be solved readings`)
    const flag = range.while === undefined ? undefined : resolve(range.while as LocalVariablePath)
    if (flag === undefined) {
      if (reading.quantity !== wider.quantity || reading.unit !== wider.unit || reading.measurand !== wider.measurand) throw new Error(`${context}: ${range.wider} does not read the quantity ${range.reading} reads`)
    } else {
      if (flag.quantity !== 'boolean' || flag.writable) throw new Error(`${context}: ${range.wider} reads what ${range.reading} reads while ${range.while}, which is not a solved flag`)
      if (reading.quantity === 'boolean' || wider.quantity === 'boolean') throw new Error(`${context}: ${range.reading} and its wider range ${range.wider} must be measured values, not on/off signals`)
    }
    if (reading.limits?.instrumentSpan === undefined || wider.limits?.instrumentSpan === undefined) throw new Error(`${context}: ${range.reading} and its wider range ${range.wider} must declare their instrument spans`)
    return { reading: reading.path, wider: wider.path, ...(flag === undefined ? {} : { while: flag.path }) }
  })
  const widerOf = new Map<VariablePath, VariablePath>()
  for (const range of compiled) {
    if (widerOf.has(range.reading)) throw new Error(`${context}: ${range.reading} has more than one wider range`)
    widerOf.set(range.reading, range.wider)
  }
  for (const start of widerOf.keys()) {
    const seen = new Set([start])
    for (let next = widerOf.get(start); next !== undefined; next = widerOf.get(next)) {
      if (seen.has(next)) throw new Error(`${context}: the wider ranges of ${start} come back to ${next}`)
      seen.add(next)
    }
  }
  return compiled
}

// An insertion's parts read what its reading reads, one by one: solved, in its
// quantity and unit, each over a hard range a drawing scales it on, and each
// part named once.
const compileInsertion = (context: string, declaration: InsertionDeclaration, resolve: VariableResolver): CompiledInsertion => {
  const reading = resolve(declaration.reading as LocalVariablePath)
  if (reading.writable) throw new Error(`${context}: insertion reading ${declaration.reading} must be a solved reading`)
  const named = declaration.groups.flat()
  if (declaration.groups.length === 0 || declaration.groups.some(group => group.length === 0)) throw new Error(`${context}: an insertion names its parts in groups, none empty`)
  if (new Set(named).size !== named.length || named.includes(declaration.reading)) throw new Error(`${context}: an insertion names each part once, apart from its reading`)
  return {
    reading: reading.path,
    insertedAt: declaration.insertedAt,
    groups: declaration.groups.map(group => group.map(local => {
      const part = resolve(local as LocalVariablePath)
      if (part.writable || part.quantity !== reading.quantity || part.unit !== reading.unit) throw new Error(`${context}: insertion part ${local} must be a solved reading of what ${declaration.reading} reads`)
      const range = part.limits?.hardRange
      if (range === undefined || !(range.max > range.min)) throw new Error(`${context}: insertion part ${local} must declare the hard range it moves over`)
      return { path: part.path, range: { min: range.min, max: range.max } }
    })),
  }
}

// A kind's semantics name its own variables and ports; every name must exist,
// a state must be solved (or an outside boundary), and a command must be one.
const compileComponentSemantics = (
  componentId: ComponentId,
  semantics: ComponentSemantics,
  variables: ReadonlyArray<VariableDescriptor>,
  ports: Readonly<Record<string, PortDefinition>>,
  parameters: unknown,
): CompiledComponentSemantics => {
  const context = `component ${componentId} semantics`
  const resolve = variablesOf(context, { id: componentId, variables })
  const portName = (name: string): PortName => {
    if (ports[name] === undefined) throw new Error(`${context} names unknown port ${name}`)
    return name as PortName
  }
  const record = parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters) ? parameters as Record<string, unknown> : {}
  return {
    ...(semantics.function === undefined ? {} : { function: semantics.function }),
    // An aspect can be read through a port, so aspects are resolved once the links are (compileAspects).
    aspects: [],
    embedded: semantics.embedded.map(device => ({
      id: device.id,
      label: device.label,
      function: device.function,
      port: portName(device.port),
      aspects: device.aspects.map(declaration => {
        if (declaration.state?.via !== undefined) throw new Error(`${context}: the ${device.id} ${declaration.aspect} is the device's own, never read through a port`)
        return compileAspect(context, declaration, resolve, resolve)
      }),
      variables: device.variables.map(local => {
        resolve(local as LocalVariablePath)
        return variablePathFor(componentId, local as LocalVariablePath)
      }),
    })),
    // An outlet whose rating the instance leaves out, or sets to zero, is unrated; readers then cannot judge "no flow" there.
    ratedOutflow: semantics.ratedOutflow.flatMap(rating => {
      const port = ports[rating.port]
      if (port === undefined || port.direction === 'in') throw new Error(`${context}: rated outflow names ${rating.port}, which is not an outlet`)
      const flow = record[rating.parameter]
      if (flow === undefined || flow === 0) return []
      if (typeof flow !== 'number' || !(flow > 0)) throw new Error(`${context}: rated outflow parameter ${rating.parameter} must be a non-negative number`)
      return [{ port: rating.port as PortName, flowKgPerS: flow }]
    }),
    portFlows: semantics.portFlows.map(flow => {
      const variable = resolve(flow.variable as LocalVariablePath)
      if (variable.quantity !== 'flowRate' || variable.writable) throw new Error(`${context}: flow through ${flow.port} names ${flow.variable}, which is not a solved flow`)
      return { port: portName(flow.port), path: variablePathFor(componentId, flow.variable as LocalVariablePath) }
    }),
    keyValues: semantics.keyValues.map(local => {
      const variable = resolve(local as LocalVariablePath)
      if (variable.writable) throw new Error(`${context}: key value ${local} is writable`)
      return variablePathFor(componentId, local as LocalVariablePath)
    }),
    meaningfulWhile: semantics.meaningfulWhile.map(qualified => {
      const flag = resolve(qualified.flag as LocalVariablePath)
      if (flag.quantity !== 'boolean' || flag.writable) throw new Error(`${context}: readings are meaningful while ${qualified.flag}, which is not a solved flag`)
      return {
        flag: variablePathFor(componentId, qualified.flag as LocalVariablePath),
        variables: qualified.variables.map(local => {
          resolve(local as LocalVariablePath)
          return variablePathFor(componentId, local as LocalVariablePath)
        }),
      }
    }),
    permissives: semantics.permissives.map(local => {
      const flag = resolve(local as LocalVariablePath)
      if (flag.quantity !== 'boolean' || flag.writable) throw new Error(`${context}: permissive ${local} is not a solved flag`)
      return variablePathFor(componentId, local as LocalVariablePath)
    }),
    widerRanges: compileWiderRanges(context, semantics.widerRanges, resolve),
    // A program can program a reading of another component, so programs are resolved once the links are (compilePrograms).
    programs: [],
    shutdownReadings: semantics.shutdownReadings.map(local => {
      const variable = resolve(local as LocalVariablePath)
      if (variable.writable || semantics.permissives.includes(local)) throw new Error(`${context}: shutdown reading ${local} must be a solved reading, not a command or a permissive`)
      return variablePathFor(componentId, local as LocalVariablePath)
    }),
    energy: semantics.energy.map((role): CompiledEnergyRole => {
      const circuits = new Set(Object.values(ports).map(port => port.circuit))
      const named = role.role === 'transfer' ? [role.from, role.to] : [role.circuit]
      for (const circuit of named) if (!circuits.has(circuit)) throw new Error(`${context}: energy ${role.role} names circuit ${circuit}, which no port has`)
      if (role.role === 'transfer') {
        if (role.from === role.to) throw new Error(`${context}: energy transfer within circuit ${role.from}`)
        return role
      }
      const rate = resolve(role.rate as LocalVariablePath)
      if (rate.quantity !== 'power' || rate.writable) throw new Error(`${context}: energy ${role.role} rate ${role.rate} must be a solved power`)
      return { ...role, rate: variablePathFor(componentId, role.rate as LocalVariablePath) }
    }),
    ...(semantics.insertion === undefined ? {} : { insertion: compileInsertion(context, semantics.insertion, resolve) }),
  }
}

/**
 * The component at the far end of a port's one link, whose variable a
 * component reads (`subject` names what it reads); null where the Plant
 * leaves the port unconnected. A port with several links reaches no one
 * component.
 */
const componentAcross = (
  component: CompiledComponent,
  via: string,
  subject: string,
  components: ReadonlyArray<CompiledComponent>,
  links: ReadonlyArray<CompiledProcessLink>,
): CompiledComponent | null => {
  const context = `component ${component.id} semantics`
  if (component.ports[via] === undefined) throw new Error(`${context}: ${subject} is read through unknown port ${via}`)
  const onPort = links.filter(link => (link.fromComponentIndex === component.index && String(link.fromPortName) === via) || (link.toComponentIndex === component.index && String(link.toPortName) === via))
  if (onPort.length > 1) throw new Error(`${context}: ${subject} is read through port ${via}, which has ${onPort.length} links, not one`)
  const link = onPort[0]
  return link === undefined ? null : components[link.fromComponentIndex === component.index ? link.toComponentIndex : link.fromComponentIndex]!
}

/**
 * A component's state aspects, in declared order, resolved against the
 * Plant's links. A state read through a port (`via`) is the variable of the
 * component on that port's one link; through a port the Plant leaves
 * unconnected it reaches none, so that aspect is not the Plant's. Another
 * component's state is not this one's to demand: such an aspect has no
 * command or isolation input.
 */
const compileAspects = (
  component: CompiledComponent,
  declarations: ReadonlyArray<StateAspectDeclaration>,
  components: ReadonlyArray<CompiledComponent>,
  links: ReadonlyArray<CompiledProcessLink>,
): ReadonlyArray<CompiledStateAspect> => {
  const context = `component ${component.id} semantics`
  const own = variablesOf(context, component)
  return declarations.flatMap(declaration => {
    const state = declaration.state
    if (state?.via === undefined) return [compileAspect(context, declaration, own, own)]
    if (declaration.command !== undefined || declaration.isolation !== undefined) throw new Error(`${context}: ${declaration.aspect} is read through port ${state.via} from another component, so it takes no command or isolation input`)
    const holder = componentAcross(component, state.via, `${declaration.aspect} state ${state.variable}`, components, links)
    return holder === null ? [] : [compileAspect(context, declaration, own, variablesOf(context, holder, 'path'))]
  })
}

/**
 * A component's programs, resolved against the Plant's links. The reading a
 * program holds is the component's own, or, through a port, the variable of
 * the component on that port's one link; a port the Plant leaves unconnected
 * reaches none, so that program is not the Plant's. The reading, the program
 * and its deviation are solved readings, the program of the reading's
 * quantity and unit.
 */
const compilePrograms = (
  component: CompiledComponent,
  declarations: ReadonlyArray<ProgramDeclaration>,
  components: ReadonlyArray<CompiledComponent>,
  links: ReadonlyArray<CompiledProcessLink>,
): CompiledComponentSemantics['programs'] => {
  const context = `component ${component.id} semantics`
  const solved = (holder: CompiledComponent, local: string): VariableDescriptor => {
    const path = variablePathFor(holder.id, local as LocalVariablePath)
    const variable = holder.variables.find(candidate => candidate.path === path)
    if (variable === undefined) throw new Error(`${context} names unknown variable ${path}`)
    if (variable.writable) throw new Error(`${context}: ${path} must be a solved reading`)
    return variable
  }
  return declarations.flatMap(declaration => {
    const holder = declaration.via === undefined ? component : componentAcross(component, declaration.via, declaration.reading, components, links)
    if (holder === null) return []
    const reading = solved(holder, declaration.reading)
    const program = solved(component, declaration.program)
    if (reading.quantity !== program.quantity || reading.unit !== program.unit) throw new Error(`${context}: ${declaration.program} does not program the quantity ${reading.path} reads`)
    return [{
      reading: reading.path,
      program: program.path,
      ...(declaration.deviation === undefined ? {} : { deviation: solved(component, declaration.deviation).path }),
    }]
  })
}

// Names readers resolve must be unambiguous: an operator's short label names
// one component, and a signal tag never reads as a component id.
const assertNamesUnambiguous = (components: ReadonlyArray<CompiledComponent>, variables: ReadonlyArray<CompiledVariable>): void => {
  assertUniqueDefined(components, component => component.metadata?.presentation?.shortLabel, 'component short label')
  const componentIds = new Set(components.map(component => String(component.id)))
  for (const variable of variables) {
    const tag = variable.descriptor.tagId
    if (tag !== undefined && componentIds.has(String(tag))) throw new Error(`signal tag ${tag} equals a component id`)
  }
  // State words name an on/off signal of their own component.
  const byPath = new Map(variables.map(variable => [String(variable.path), variable]))
  for (const component of components) {
    for (const local of Object.keys(component.metadata?.presentation?.states ?? {})) {
      const variable = byPath.get(`${component.id}.${local}`)
      if (variable === undefined || variable.descriptor.quantity !== 'boolean') throw new Error(`component ${component.id} names state words for ${local}, which is not one of its on/off signals`)
    }
    for (const local of [...Object.keys(component.metadata?.presentation?.names ?? {}), ...Object.keys(component.metadata?.presentation?.shortNames ?? {})]) {
      if (!byPath.has(`${component.id}.${local}`)) throw new Error(`component ${component.id} names a reading ${local}, which is not one of its variables`)
    }
  }
}

// A pushbutton is an on/off command of its own component, marked once, that
// no state aspect holds: an aspect's command or isolation input stands until
// it is written again.
const assertPushbuttonsMomentary = (components: ReadonlyArray<CompiledComponent>, variables: ReadonlyArray<CompiledVariable>): void => {
  const byPath = new Map(variables.map(variable => [String(variable.path), variable.descriptor]))
  for (const component of components) {
    const momentary = component.metadata?.presentation?.momentary ?? []
    assertUnique(momentary, local => local, `component ${component.id} momentary input`)
    const aspects = [...component.semantics.aspects, ...component.semantics.embedded.flatMap(device => device.aspects)]
    const held = new Set(aspects.flatMap(aspect => [aspect.command, aspect.isolation].flatMap(path => path === undefined ? [] : [String(path)])))
    for (const local of momentary) {
      const path = `${component.id}.${local}`
      const variable = byPath.get(path)
      if (variable === undefined || !variable.writable || variable.actuation !== 'command' || variable.quantity !== 'boolean') throw new Error(`component ${component.id} marks ${local} momentary, which is not one of its on/off commands`)
      if (held.has(path)) throw new Error(`component ${component.id} marks ${local} momentary, but it is the input of a state aspect, which holds what it demands`)
    }
  }
}

// A command declared not offered is one of the component's own commands, and
// the values it names are values that command takes.
const assertNotOfferedCommands = (components: ReadonlyArray<CompiledComponent>, variables: ReadonlyArray<CompiledVariable>): void => {
  const byPath = new Map(variables.map(variable => [String(variable.path), variable.descriptor]))
  for (const component of components) {
    for (const [local, declaration] of Object.entries(component.metadata?.presentation?.notOffered ?? {})) {
      const variable = byPath.get(`${component.id}.${local}`)
      if (variable === undefined || !variable.writable || variable.actuation !== 'command') throw new Error(`component ${component.id} declares ${local} not offered, which is not one of its commands`)
      for (const value of declaration.values ?? []) {
        if ((typeof value === 'boolean') !== (variable.quantity === 'boolean')) throw new Error(`component ${component.id} declares ${local} not offered at ${String(value)}, which it does not take`)
      }
    }
  }
}

// What writing a variable does, and what a ratio measures, are declared for
// every variable, so no reader has to guess a command from a name.
const assertVariableSemantics = (variables: ReadonlyArray<CompiledVariable>): void => {
  for (const variable of variables) {
    if (variable.descriptor.writable && variable.descriptor.actuation === undefined) throw new Error(`writable variable ${variable.path} must declare its actuation`)
    if (!variable.descriptor.writable && variable.descriptor.actuation !== undefined) throw new Error(`read-only variable ${variable.path} cannot declare an actuation`)
    if (variable.descriptor.quantity === 'ratio' && variable.descriptor.measurand === undefined) throw new Error(`ratio variable ${variable.path} must declare its measurand`)
  }
}

const signalBindingFor = (variable: CompiledVariable): ProcessSignalBinding => ({
  path: variable.path,
  ...(variable.descriptor.tagId === undefined ? {} : { tagId: variable.descriptor.tagId }),
  ...(variable.descriptor.equipmentId === undefined ? {} : { equipmentId: variable.descriptor.equipmentId }),
  ...(variable.descriptor.description === undefined ? {} : { description: variable.descriptor.description }),
  ...(variable.descriptor.externalRefs === undefined ? {} : { externalRefs: variable.descriptor.externalRefs }),
  capabilities: deriveProcessVariableCapabilities({ descriptor: variable.descriptor, published: variable.published }),
  ...(variable.descriptor.limits === undefined ? {} : { limits: variable.descriptor.limits }),
  label: variable.descriptor.label,
  kind: variable.descriptor.kind,
  discipline: variable.descriptor.discipline,
  quantity: variable.descriptor.quantity,
  unit: variable.descriptor.unit,
  writable: variable.descriptor.writable,
  ...(variable.descriptor.actuation === undefined ? {} : { actuation: variable.descriptor.actuation }),
  ...(variable.descriptor.measurand === undefined ? {} : { measurand: variable.descriptor.measurand }),
  ...(variable.descriptor.simulatorOnly === undefined ? {} : { simulatorOnly: variable.descriptor.simulatorOnly }),
  ...(variable.descriptor.faultTruth === undefined ? {} : { faultTruth: variable.descriptor.faultTruth }),
  published: variable.published,
  owner: variable.owner,
})

const validateSignalMetadata = (variables: ReadonlyArray<CompiledVariable>): void => {
  for (const variable of variables) {
    if (variable.descriptor.tagId === undefined) continue
    const capabilities = deriveProcessVariableCapabilities({ descriptor: variable.descriptor, published: variable.published })
    if (!capabilities.aiVisible && !capabilities.procedureRelevant && !capabilities.operatorFacing) {
      throw new Error(`process signal tag ${variable.descriptor.tagId} on ${variable.path} is not visible to AI, procedures, or operators`)
    }
  }
}

const parameterRecord = (component: CompiledComponent): Record<string, unknown> => {
  if (!component.parameters || typeof component.parameters !== 'object' || Array.isArray(component.parameters)) {
    throw new Error(`component ${component.id} parameters are not an object`)
  }
  return component.parameters as Record<string, unknown>
}

const assertPortConnected = (
  component: CompiledComponent,
  links: ReadonlyArray<CompiledProcessLink>,
  portName: string,
  direction: 'incoming' | 'outgoing',
): void => {
  const connected = links.some(link =>
    direction === 'incoming'
      ? link.toComponentIndex === component.index && String(link.toPortName) === portName
      : link.fromComponentIndex === component.index && String(link.fromPortName) === portName,
  )
  if (!connected) throw new Error(`component ${component.id} ${component.kind} requires ${direction} connection on port ${portName}`)
}

const validateValveComponent = (component: CompiledComponent): void => {
  if (component.kind !== 'processValve' && component.kind !== 'steamValve') return
  const parameters = parameterRecord(component)
  const mode = parameters.valveMode
  // A safety valve lifts on its set pressure; a relief valve on its set pressure or its pressure controller.
  if (mode === 'safety' && parameters.setpointMPa === undefined) {
    throw new Error(`component ${component.id} safety valve requires setpointMPa`)
  }
  if (mode === 'relief' && parameters.setpointMPa === undefined && parameters.controller === undefined) {
    throw new Error(`component ${component.id} relief valve requires setpointMPa or a controller`)
  }
  if (typeof parameters.reseatMPa === 'number' && typeof parameters.setpointMPa === 'number' && parameters.reseatMPa > parameters.setpointMPa) {
    throw new Error(`component ${component.id} valve reseatMPa cannot exceed setpointMPa`)
  }
}

const validateValveControllerBindings = (
  components: ReadonlyArray<CompiledComponent>,
  variables: ReadonlyArray<CompiledVariable>,
): void => {
  const variableByPath = new Map(variables.map(variable => [variable.path, variable]))
  for (const component of components) {
    if (component.kind !== 'processValve' && component.kind !== 'steamValve') continue
    const parameters = parameterRecord(component)
    const controller = parameters.controller
    if (controller === undefined) continue
    const measuredPath = (controller as { readonly measuredPath?: unknown }).measuredPath
    if (typeof measuredPath !== 'string') {
      throw new Error(`component ${component.id} valve controller measuredPath must be a variable path`)
    }
    const measuredVariable = variableByPath.get(measuredPath as VariablePath)
    if (!measuredVariable) {
      throw new Error(`component ${component.id} valve controller references unknown measuredPath ${measuredPath}`)
    }
    if (measuredVariable.descriptor.quantity === 'boolean') {
      throw new Error(`component ${component.id} valve controller measuredPath must reference a numeric variable: ${measuredPath}`)
    }
    const operator = valvePositionController(component)?.operator
    const bindings = operatorControllerBindings(component)
    if (operator && bindings) {
      const setpoint = variableByPath.get(bindings.setpoint)
      if (!setpoint || setpoint.descriptor.quantity !== measuredVariable.descriptor.quantity || setpoint.descriptor.unit !== measuredVariable.descriptor.unit) {
        throw new Error(`component ${component.id} controller setpoint quantity and unit must match measuredPath ${measuredPath}`)
      }
    }
    const permissive = (controller as { readonly permissive?: { readonly path: string } }).permissive
    if (permissive === undefined) continue
    const permissiveVariable = variableByPath.get(permissive.path as VariablePath)
    if (!permissiveVariable) {
      throw new Error(`component ${component.id} valve controller permissive references unknown path ${permissive.path}`)
    }
    if (permissiveVariable.descriptor.quantity === 'boolean') {
      throw new Error(`component ${component.id} valve controller permissive must reference a numeric variable: ${permissive.path}`)
    }
  }
}

const validateHeatExchangerComponent = (component: CompiledComponent, links: ReadonlyArray<CompiledProcessLink>): void => {
  if (component.kind !== 'heatExchanger') return
  assertPortConnected(component, links, 'hotIn', 'incoming')
  assertPortConnected(component, links, 'hotOut', 'outgoing')
  assertPortConnected(component, links, 'coldIn', 'incoming')
  assertPortConnected(component, links, 'coldOut', 'outgoing')
  for (const side of ['hot', 'cold']) {
    const services = new Set(links.filter(link => link.kind === 'fluidFlow'
      && ((link.toComponentIndex === component.index && String(link.toPortName) === `${side}In`)
        || (link.fromComponentIndex === component.index && String(link.fromPortName) === `${side}Out`)))
      .map(link => link.service))
    if (services.size !== 1 || services.has(undefined)) {
      throw new Error(`heat exchanger ${component.id} ${side} circuit requires one named fluid service across its inlet and outlet`)
    }
  }
}

const validateAccumulatorComponent = (component: CompiledComponent, links: ReadonlyArray<CompiledProcessLink>): void => {
  if (component.kind !== 'accumulator') return
  const parameters = parameterRecord(component)
  const totalVolume = parameters.totalVolumeM3
  const initialInventory = parameters.initialLiquidInventoryKg
  const density = libraryParameterNumber(component, 'liquidDensityKgPerM3')
  if (typeof totalVolume !== 'number' || typeof initialInventory !== 'number' || typeof density !== 'number') {
    throw new Error(`component ${component.id} accumulator parameters failed numeric validation`)
  }
  if (initialInventory / density >= totalVolume) throw new Error(`component ${component.id} accumulator initial liquid inventory must leave gas volume`)
  if (typeof parameters.minimumUsableInventoryKg === 'number' && parameters.minimumUsableInventoryKg > initialInventory) {
    throw new Error(`component ${component.id} accumulator minimumUsableInventoryKg cannot exceed initialLiquidInventoryKg`)
  }
  assertPortConnected(component, links, 'outlet', 'outgoing')
}

const validateContainmentComponent = (component: CompiledComponent, links: ReadonlyArray<CompiledProcessLink>): void => {
  if (component.kind !== 'containmentVolume') return
  assertPortConnected(component, links, 'massEnergyIn', 'incoming')
}

const validateElectricalSupportComponent = (component: CompiledComponent, links: ReadonlyArray<CompiledProcessLink>): void => {
  const params = parameterRecord(component)
  const incomingPort = (port: string) => links.some(link => link.kind === 'electricalPower' && link.toComponentIndex === component.index && String(link.toPortName) === port)
  if (component.kind === 'battery' && (params.charger !== undefined) !== incomingPort('chargerPower')) {
    throw Error(`component ${component.id}: an integrated charger declaration and its actual chargerPower supply must be provided together`)
  }
  if ((component.kind === 'processValve' || component.kind === 'steamValve') && (params.powerLossBehavior !== undefined) !== incomingPort('motorPower')) {
    throw Error(`component ${component.id}: a motorPower supply and its authored powerLossBehavior must be provided together`)
  }
}

/** Forward finite storage delivery represents branching, not source-sharing
 * dispatch or reconvergent supply paths. Ordinary upstream AC source merges
 * remain valid; a battery's charger is a separate energy boundary. */
const validateFiniteStorageSupplies = (components: ReadonlyArray<CompiledComponent>, links: ReadonlyArray<CompiledProcessLink>): void => {
  const feeds = new Map<number, CompiledProcessLink[]>()
  for (const link of links) if (link.kind === 'electricalPower') feeds.set(link.toComponentIndex, [...feeds.get(link.toComponentIndex) ?? [], link])
  const memo = new Map<number, ReadonlySet<string>>()
  const visiting = new Set<number>()
  const origins = (index: number): ReadonlySet<string> => {
    const retained = memo.get(index)
    if (retained) return retained
    const component = components[index]!
    if (component.kind === 'battery') return new Set([String(component.id)])
    if (visiting.has(index)) throw Error('Process Plant electrical supply graph contains a directed cycle')
    visiting.add(index)
    const found = new Set((feeds.get(index) ?? []).flatMap(link => [...origins(link.fromComponentIndex)]))
    visiting.delete(index)
    memo.set(index, found)
    return found
  }
  for (const [index, incoming] of feeds) {
    const ports = new Map<string, CompiledProcessLink[]>()
    for (const link of incoming) ports.set(String(link.toPortName), [...ports.get(String(link.toPortName)) ?? [], link])
    for (const [port, supplies] of ports) {
      if (supplies.length === 1) continue
      const storage = new Set(supplies.flatMap(link => [...origins(link.fromComponentIndex)]))
      if (storage.size > 0) throw Error(`component ${components[index]!.id}.${port} merges finite-storage supply paths from ${[...storage].join(', ')}; source-sharing dispatch and reconvergent storage supplies are not represented`)
    }
  }
}

const validateStrongComponentContracts = (
  components: ReadonlyArray<CompiledComponent>,
  links: ReadonlyArray<CompiledProcessLink>,
): void => {
  validateFiniteStorageSupplies(components, links)
  for (const component of components) {
    validateValveComponent(component)
    validateHeatExchangerComponent(component, links)
    validateAccumulatorComponent(component, links)
    validateContainmentComponent(component, links)
    validateElectricalSupportComponent(component, links)
  }
}

export const compilePlantGraph = (
  input: unknown,
  registry: ReadonlyMap<ComponentKind, ComponentDefinition>,
): CompiledPlantGraph => {
  const spec = plantGraphSpecSchema.parse(input)
  assertUnique(spec.components, component => component.id, 'component id')
  assertUnique(spec.connections, connection => connection.id, 'connection id')
  assertUnique(spec.publishedVariables, path => path, 'published variable')

  const componentIndexById = new Map<ComponentId, number>()
  const definitions = new Map<ComponentId, ComponentDefinition>()
  const portDefinitions = new Map<ComponentId, Readonly<Record<string, PortDefinition>>>()
  const programDeclarations: Array<ReadonlyArray<ProgramDeclaration>> = []
  const aspectDeclarations: Array<ReadonlyArray<StateAspectDeclaration>> = []
  const ownSemantics: CompiledComponent[] = spec.components.map((component, index) => {
    const definition = resolveDefinition(registry, component.kind)
    const parameters = parseWithContext(definition.parametersSchema, component.parameters, `component ${component.id} parameters`)
    const declaredVariables = [...definition.variables, ...(definition.resolveAdditionalVariables?.({ component, parameters }) ?? [])]
    assertUnique(declaredVariables, variable => variable.path, `component ${component.id} declared variable path`)
    assertComponentVariableOverridesValid(component.id, declaredVariables, component.variables)
    const overrideByPath = new Map(component.variables.map(override => [override.path, override]))
    const ports = resolveComponentPorts(component.id, definition, component, parameters)
    componentIndexById.set(component.id, index)
    definitions.set(component.id, definition)
    portDefinitions.set(component.id, ports)
    const declared = definition.semantics(parameters)
    programDeclarations.push(declared.programs)
    aspectDeclarations.push(declared.aspects)
    const variables = declaredVariables.map(variable => applyComponentVariableOverride({
      ...variable,
      path: variablePathFor(component.id, variable.path),
    }, overrideByPath.get(variable.path)))
    const compiled: CompiledComponent = {
      index,
      id: component.id,
      kind: component.kind,
      label: component.label,
      parameters,
      ...(component.metadata === undefined ? {} : { metadata: component.metadata }),
      ports: compilePorts(component.id, { ...definition, ports }),
      variables,
      semantics: compileComponentSemantics(component.id, declared, variables, ports, parameters),
    }
    return compiled
  })

  const linksByKind = emptyLinksByKind()
  const incomingLinksByComponent: number[][] = spec.components.map(() => [])
  const outgoingLinksByComponent: number[][] = spec.components.map(() => [])
  const mutableLinksByService = new Map<ConnectionService, number[]>()
  const linkVariableDeclarations: Array<ReadonlyArray<ProcessLinkVariableDescriptor>> = []
  const links: CompiledProcessLink[] = spec.connections.map((connection, index) => {
    const from = parsePortRef(connection.from)
    const to = parsePortRef(connection.to)
    const fromComponentIndex = componentIndexById.get(from.componentId)
    const toComponentIndex = componentIndexById.get(to.componentId)
    if (fromComponentIndex === undefined) throw new Error(`connection ${connection.id} references unknown component: ${from.componentId}`)
    if (toComponentIndex === undefined) throw new Error(`connection ${connection.id} references unknown component: ${to.componentId}`)
    const fromDefinition = definitions.get(from.componentId)
    const toDefinition = definitions.get(to.componentId)
    if (!fromDefinition || !toDefinition) throw new Error(`connection ${connection.id} failed to resolve component definitions`)
    const fromPorts = portDefinitions.get(from.componentId)
    const toPorts = portDefinitions.get(to.componentId)
    if (!fromPorts || !toPorts) throw new Error(`connection ${connection.id} failed to resolve component ports`)
    const fromPort = fromPorts[from.portName]
    const toPort = toPorts[to.portName]
    if (!fromPort) throw new Error(`connection ${connection.id} references unknown port: ${from.componentId}.${from.portName}`)
    if (!toPort) throw new Error(`connection ${connection.id} references unknown port: ${to.componentId}.${to.portName}`)
    if (!compatiblePortKinds(fromPort, toPort)) throw new Error(`connection ${connection.id} has incompatible port kinds: ${fromPort.kind} -> ${toPort.kind}`)
    if (!directionAllowsConnection(fromPort, toPort)) throw new Error(`connection ${connection.id} has invalid port directions: ${fromPort.direction} -> ${toPort.direction}`)
    const declaredVariables = [...connection.variables, ...electricalLinkVariables(connection, spec.components[fromComponentIndex]!.label, spec.components[toComponentIndex]!.label)]
    linkVariableDeclarations.push(declaredVariables)
    const inferredKind = inferConnectionKind(fromPort, toPort)
    const kind = connection.connectionKind
    if (kind !== inferredKind) {
      throw new Error(`connection ${connection.id} declares connection kind ${kind} but port kinds require ${inferredKind}`)
    }
    const compiled: CompiledProcessLink = {
      index,
      id: connection.id,
      kind,
      fromComponentIndex,
      fromPortIndex: ownSemantics[fromComponentIndex]?.ports[from.portName]?.index ?? -1,
      fromPortName: from.portName as PortName,
      toComponentIndex,
      toPortIndex: ownSemantics[toComponentIndex]?.ports[to.portName]?.index ?? -1,
      toPortName: to.portName as PortName,
      ...(connection.service === undefined ? {} : { service: connection.service }),
      ...(connection.nominalFluid === undefined ? {} : { nominalFluid: connection.nominalFluid }),
      ...(connection.designPhase === undefined ? {} : { designPhase: connection.designPhase }),
      ...(connection.solverModel === undefined ? {} : { solverModel: connection.solverModel }),
      ...(connection.physical === undefined ? {} : { physical: connection.physical }),
      ...(connection.metadata === undefined ? {} : { metadata: connection.metadata }),
      variables: declaredVariables.map(variable => ({
        ...variable,
        ...linkVariableSemanticsFor(variable.path),
        path: processLinkVariablePathFor(connection.id, variable.path),
      })),
    }
    linksByKind[kind].push(index)
    incomingLinksByComponent[toComponentIndex]?.push(index)
    outgoingLinksByComponent[fromComponentIndex]?.push(index)
    if (connection.service !== undefined) {
      const serviceLinks = mutableLinksByService.get(connection.service) ?? []
      serviceLinks.push(index)
      mutableLinksByService.set(connection.service, serviceLinks)
    }
    return compiled
  })
  const components: ReadonlyArray<CompiledComponent> = ownSemantics.map(component => ({
    ...component,
    semantics: {
      ...component.semantics,
      aspects: compileAspects(component, aspectDeclarations[component.index]!, ownSemantics, links),
      programs: compilePrograms(component, programDeclarations[component.index]!, ownSemantics, links),
    },
  }))
  const published = new Set(spec.publishedVariables)
  const componentVariables: CompiledVariable[] = components.flatMap(component =>
    component.variables.map(descriptor => ({
      path: descriptor.path,
      owner: { type: 'component' as const, componentIndex: component.index },
      descriptor,
      published: published.has(descriptor.path),
    })),
  )
  const linkVariables: CompiledVariable[] = links.flatMap(link =>
    link.variables.map(descriptor => {
      const source = linkVariableDeclarations[link.index]?.find(variable => processLinkVariablePathFor(link.id, variable.path) === descriptor.path)
      if (!source) throw new Error(`connection ${link.id} failed to resolve variable ${descriptor.path}`)
      return {
        path: descriptor.path,
        owner: { type: 'link' as const, linkIndex: link.index },
        descriptor,
        published: published.has(descriptor.path),
        initialValue: source.initialValue,
      }
    }),
  )
  const variables = [...componentVariables, ...linkVariables]
  assertUnique(variables, variable => variable.path, 'variable path')
  assertUniqueDefined(variables, variable => variable.descriptor.tagId, 'process signal tag id')
  validateSignalMetadata(variables)
  assertVariableSemantics(variables)
  assertNamesUnambiguous(components, variables)
  // A line's short names name its own variables, as a component's do (assertPresentationTargets).
  for (const link of links) for (const local of Object.keys(link.metadata?.presentation?.shortNames ?? {})) {
    if (!variables.some(variable => variable.path === processLinkVariablePathFor(link.id, local as never))) throw new Error(`connection ${link.id} names a reading ${local}, which is not one of its variables`)
  }
  assertPushbuttonsMomentary(components, variables)
  assertNotOfferedCommands(components, variables)
  validateValveControllerBindings(components, variables)
  validateProcessLinkContracts(links)
  validateStrongComponentContracts(components, links)
  const availableVariablePaths = new Set(variables.map(variable => variable.path))
  for (const path of published) {
    if (!availableVariablePaths.has(path)) throw new Error(`published variable does not exist: ${path}`)
  }

  const signalBindings = variables.map(signalBindingFor)
  const signalBindingByPath = new Map(signalBindings.map(binding => [binding.path, binding]))
  const signalBindingByTagId = new Map<ProcessSignalTagId, ProcessSignalBinding>()
  const signalBindingByExternalRef = new Map<string, ProcessSignalBinding>()
  for (const binding of signalBindings) {
    if (binding.tagId !== undefined) signalBindingByTagId.set(binding.tagId, binding)
    for (const externalRef of binding.externalRefs ?? []) {
      const existing = signalBindingByExternalRef.get(externalRef)
      if (existing !== undefined) throw new Error(`duplicate process signal external ref: ${externalRef}`)
      signalBindingByExternalRef.set(externalRef, binding)
    }
  }

  return {
    specId: spec.id,
    title: spec.title,
    timestep: spec.timestep,
    components,
    componentIndexById,
    links,
    linksByKind,
    incomingLinksByComponent,
    outgoingLinksByComponent,
    linksByService: new Map([...mutableLinksByService.entries()].map(([service, indexes]) => [service, [...indexes]])),
    variables,
    signalBindings,
    signalBindingByPath,
    signalBindingByTagId,
    signalBindingByExternalRef,
  }
}
