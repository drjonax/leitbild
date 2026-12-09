import { z } from 'zod'
import { lexiconSchema, unitLexiconSchema } from './lexicon.ts'

/**
 * The structure of an Einsatz Pack Selection config. It names no asset type:
 * unit types, task templates, load classes, properties and all wording are
 * data. This module holds structure only and imports no map catalogue, so UI
 * code may read the types; `einsatzConfigSchema` in `config-validation.ts` is
 * the authoritative parser, adding every semantic refusal.
 */

/** Ids the configuration declares and references: types, templates, load classes, priorities, properties, tags, services, groups and sides. */
export const configIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/).max(64)
const labelSchema = z.string().trim().min(1).max(120)
const pluralSchema = z.object({ one: labelSchema, other: labelSchema }).strict()
const iconSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(100)
const idList = (max: number) => z.array(configIdSchema).max(max)
/** A number is stated where it is used: a missing one is refused by its key, and no default decides it. */
const finite = z.number({ error: issue => issue.input === undefined ? `${String(issue.path?.at(-1))} is not stated; state it, because no default decides it` : undefined }).finite()
const seconds = finite.min(0).max(86_400)
const metres = finite.positive().max(100_000)

/**
 * How a unit moves: `road` is routed on the road network, `direct` is a
 * straight line. `mobilizeS` is the turnout time a stationary unit spends
 * mobilizing before it departs for a task.
 */
const mobilitySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('road'), speedFactor: finite.positive().max(4), mobilizeS: seconds }).strict(),
  z.object({ mode: z.literal('direct'), speedMps: finite.positive().max(400), mobilizeS: seconds }).strict(),
])

/**
 * The extension point. This closed component set and the mobility modes are
 * the only places a new mechanic enters: a documented change inside this Pack
 * (schema, validation and refusal, engine step, neutral wording, tests), never
 * a branch for one unit type.
 */
export const componentsSchema = z.object({
  mobility: mobilitySchema.optional(),
  service: z.object({ provides: idList(16).min(1), onSceneS: seconds }).strict().optional(),
  carry: z.object({ capacity: z.number().int().min(1).max(100), classes: idList(16).min(1) }).strict().optional(),
  receiving: z.object({ accepts: idList(16).min(1), slots: z.number().int().min(1).max(100), handoverS: seconds, accepting: z.boolean() }).strict().optional(),
  sensor: z.object({ detectM: metres, identifyM: finite.min(0).max(100_000) }).strict().optional(),
  signature: z.object({
    factor: finite.positive().max(10),
    haltedFactor: finite.positive().max(1),
    concealAfterS: seconds,
    firedFactor: finite.min(1).max(10),
  }).strict().optional(),
  effector: z.object({ rangeM: metres, fireRate: finite.positive().max(100), targets: idList(16).min(1) }).strict().optional(),
  durability: z.object({ stepFireS: finite.positive().max(86_400) }).strict().optional(),
}).strict()

/** `show`: the dispatch surface shows the property's value on the unit's row and card. */
const propertyBase = { id: configIdSchema, label: labelSchema, show: z.boolean().default(false) }
/** A typed property of a unit type; instances hold their own values. */
export const propertySchema = z.discriminatedUnion('kind', [
  z.object({ ...propertyBase, kind: z.literal('number'), unit: z.string().trim().min(1).max(16).optional(), min: finite.optional(), max: finite.optional(), default: finite }).strict(),
  z.object({ ...propertyBase, kind: z.literal('boolean'), default: z.boolean() }).strict(),
  z.object({ ...propertyBase, kind: z.literal('enum'), values: z.array(z.object({ id: configIdSchema, label: labelSchema }).strict()).min(1).max(32), default: configIdSchema }).strict(),
])

export const roeModes = ['hold', 'return-fire', 'free'] as const
/** The five closed, parameterised reflexes a unit type may carry. */
export const standingOrdersSchema = z.object({
  deliver: z.enum(['nearest-accepting', 'none']).optional(),
  return: z.object({ afterIdleS: seconds }).strict().optional(),
  roe: z.enum(roeModes).optional(),
  withdraw: z.object({ whenDamaged: z.boolean() }).strict().optional(),
  onStepLost: z.object({ createTask: configIdSchema, perStep: z.record(configIdSchema, z.number().int().min(1).max(20)) }).strict().optional(),
}).strict()

export const unitTypeSchema = z.object({
  id: configIdSchema,
  label: labelSchema,
  icon: iconSchema,
  tags: idList(16).default([]),
  public: z.boolean().default(false),
  components: componentsSchema,
  properties: z.array(propertySchema).max(24).default([]),
  lexicon: unitLexiconSchema.optional(),
  standingOrders: standingOrdersSchema.optional(),
  /** The library type a published unit type was expanded from (`library.ts`); a note only, read by nothing. */
  'expanded-from': configIdSchema.optional(),
}).strict()

/** A closed comparison on a declared property: `atLeast`/`atMost` for numbers, `equals` for booleans and enums. */
export const conditionSchema = z.union([
  z.object({ property: configIdSchema, atLeast: finite, atMost: finite.optional() }).strict(),
  z.object({ property: configIdSchema, atMost: finite }).strict(),
  z.object({ property: configIdSchema, equals: z.union([z.boolean(), configIdSchema]) }).strict(),
])

/** `count` units providing `provides`, each meeting every `where` comparison. */
export const requirementSchema = z.object({
  provides: configIdSchema,
  count: z.number().int().min(1).max(20),
  label: pluralSchema,
  where: z.array(conditionSchema).max(8).default([]),
}).strict()

/** `priority` is the priority of tasks made from the template unless the task names its own; without one, a task takes the lowest declared priority. */
export const taskTemplateSchema = z.object({
  id: configIdSchema,
  label: labelSchema,
  icon: iconSchema,
  priority: configIdSchema.optional(),
  requires: z.array(requirementSchema).max(12).default([]),
}).strict()

/**
 * What a carrier picks up, counted per class. Load classes carry no
 * priority: a task's urgency is its own priority. Coverage and pick-up take
 * the classes in declared order.
 */
export const loadClassSchema = z.object({ id: configIdSchema, label: labelSchema, code: z.string().trim().min(1).max(8), noun: pluralSchema }).strict()

/**
 * A task priority, declared highest first. `code` is the short form shown
 * on rows and cards ("P1"). `responseTargetS`, when declared, is how long a
 * task of this priority may wait before it is overdue.
 */
export const prioritySchema = z.object({
  id: configIdSchema,
  label: labelSchema,
  code: z.string().trim().min(1).max(8),
  responseTargetS: finite.positive().max(86_400).optional(),
}).strict()

/**
 * A group of units: a heading the dispatch surface lists its units under.
 * Once any group is declared, every unit that is not of a public type names
 * exactly one. `category` is the heading of related groups, in the
 * Scenario's own words ("Haulers", "Crews"). Only in a Scenario with sides
 * does a group also become an operator role (`group:<id>`) commanding
 * exactly its units; `side` is required exactly then. The labels may become
 * role labels, so they keep a role label's length.
 */
export const groupSchema = z.object({
  id: configIdSchema,
  label: z.string().trim().min(1).max(80),
  category: z.string().trim().min(1).max(80),
  side: configIdSchema.optional(),
}).strict()

/** Every field defaults to empty, so `{}` is a valid configuration declaring nothing. */
export const einsatzConfigShapeSchema = z.object({
  hostility: z.record(configIdSchema, idList(16)).default({}),
  lexicon: lexiconSchema.default({}),
  loadClasses: z.array(loadClassSchema).max(12).default([]),
  unitTypes: z.array(unitTypeSchema).max(100).default([]),
  taskTemplates: z.array(taskTemplateSchema).max(100).default([]),
  priorities: z.array(prioritySchema).max(12).default([]),
  groups: z.array(groupSchema).max(100).default([]),
}).strict()

export type EinsatzConfig = z.output<typeof einsatzConfigShapeSchema>

/**
 * The `world.einsatz.configuration` answer: the whole configuration in force
 * and its revision. It lives here, beside the structure it carries, so the
 * Dispatch panel validates the answer in the browser with the schema the Capability
 * declares, without loading the engine.
 */
export const configurationOutputSchema = z.object({ revision: z.number().int().nonnegative(), config: einsatzConfigShapeSchema }).strict()
export type UnitType = z.output<typeof unitTypeSchema>
export type UnitComponents = z.output<typeof componentsSchema>
export type Mobility = z.output<typeof mobilitySchema>
export type UnitProperty = z.output<typeof propertySchema>
export type StandingOrders = z.output<typeof standingOrdersSchema>
export type TaskTemplate = z.output<typeof taskTemplateSchema>
export type Requirement = z.output<typeof requirementSchema>
export type Condition = z.output<typeof conditionSchema>
export type LoadClass = z.output<typeof loadClassSchema>
export type Priority = z.output<typeof prioritySchema>
export type Group = z.output<typeof groupSchema>
