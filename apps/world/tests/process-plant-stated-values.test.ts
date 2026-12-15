import { describe, expect, test } from 'bun:test'
import { read, show } from '@shared/components'
import { compileProcessPlant, createProcessPlantRuntime, createPwrReferencePlantDefinition } from '../src/packs/process-plant/index.ts'
import { processPlantLibraryRoot } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { processPlantReadRecord } from '../src/packs/process-plant/read-record.ts'
import { statedOrderFindings, statedValuesFor, valuesAt } from '../src/packs/process-plant/stated-values.ts'
import { referenceSetpoints, setpoint } from '../src/packs/process-plant/specs/reference-setpoints.ts'
import { pwrReferenceTemplate, withStatedComponentValues } from '../src/packs/process-plant/specs/pwr-reference-template.ts'
import rawTemplate from '../src/packs/process-plant/specs/pwr-reference-template.graph.json'

// Component library programme, step 8: the reference PWR's trip, relief and actuation setpoints are stated once each,
// with the class "decided" and evidence, read from there by the graph and the automation, and ordered; the read record
// gives each order a verdict on the values in force, and a Plant that breaks one still compiles and runs.

const plant = (loopCount = 4, parameterOverrides?: Record<string, unknown>) => {
  const definition = createPwrReferencePlantDefinition({ id: 'plant:stated', loopCount })
  return compileProcessPlant(parameterOverrides === undefined ? definition : { ...definition, operatingPoint: { ...definition.operatingPoint, parameterOverrides } })
}

describe('stated trip and relief setpoints', () => {
  test('the two relief pressures are two properties, read where the Plant reads them, in order', () => {
    const compiled = plant()
    const at = (name: keyof typeof referenceSetpoints.values) => referenceSetpoints.values[name].at.flatMap(address => valuesAt(compiled, address)).map(found => found.value)
    expect(at('pressurizer-relief-opening')).toEqual([16.2])
    expect(at('porv-open')).toEqual([16.18])
    expect(at('porv-reseat')).toEqual([15.85])
    expect(setpoint('porv-reseat')).toBeLessThan(setpoint('porv-open'))
    expect(setpoint('porv-open')).toBeLessThan(setpoint('pressurizer-relief-opening'))
    expect(at('main-steam-safety-valves-opening')).toEqual(Array(12).fill(8.27))
    expect(at('steam-generator-low-low-level-reactor-trip')).toEqual(Array(20).fill(20)) // four trips, four actuations, the turbine-driven pump's vote of four, two motor-driven pumps' holds of four
    expect(at('steam-generator-high-high-level')).toEqual([82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82, 82])
    expect(at('steam-generator-relief-valve-opening')).toEqual([7.86, 7.86, 7.86, 7.86])
    expect(at('pressurizer-low-level-cutoff')).toEqual([17, 17, 17, 17, 17])
    expect(at('grid-sustained-low-frequency-turbine-trip')).toEqual([49])
    for (const entry of Object.values(referenceSetpoints.values)) expect(entry.class).toBe('decided')
    expect(statedOrderFindings(compiled, referenceSetpoints).map(finding => finding.verdict)).toEqual(Array(16).fill('met'))
  })

  test('a model ref names its stated values and their file; another ref states none', () => {
    expect(statedValuesFor('process-plant.pwr.reference')).toEqual({ stated: referenceSetpoints, file: 'specs/reference-setpoints.ts' })
    expect(statedValuesFor('process-plant.ld01.unit')).toBeUndefined()
  })

  test('every loop count reads every stated value', () => {
    for (const loopCount of [2, 3, 4, 5, 6]) {
      const compiled = plant(loopCount)
      for (const [name, entry] of Object.entries(referenceSetpoints.values)) {
        const values = entry.at.flatMap(address => valuesAt(compiled, address))
        expect(values.length > 0 ? name : `${name} not read at ${loopCount} loops`).toBe(name)
        expect(values.every(found => found.value === entry.value)).toBe(true)
      }
    }
  })

  test('an order is a verdict, never a refusal: an inverted override reads not met and the Plant still runs', () => {
    const verdict = (compiled: ReturnType<typeof plant>, below: string, above: string) => statedOrderFindings(compiled, referenceSetpoints).find(finding => finding.below === below && finding.above === above)
    expect(verdict(plant(4, { pressurizer: { reliefSetpointMPa: 16.3 } }), 'porv-open', 'pressurizer-relief-opening')).toMatchObject({ verdict: 'met' })
    const inverted = plant(4, { pressurizer: { reliefSetpointMPa: 16.1 } })
    expect(verdict(inverted, 'porv-open', 'pressurizer-relief-opening')).toMatchObject({ below: 'porv-open', above: 'pressurizer-relief-opening', verdict: 'not met', why: 'porv-open 16.18 at pzr-pressure-high-relief, pressurizer-relief-opening 16.1 at pressurizer' })
    expect(verdict(plant(4, { pressurizer: { reliefSetpointMPa: 16.18 } }), 'porv-open', 'pressurizer-relief-opening')).toMatchObject({ verdict: 'too close to call' })
    expect(verdict(plant(4, { safetyInjectionBlockLogic: { p11PressureMPa: 12.5 } }), 'safety-injection-low-pressure', 'p-11')).toMatchObject({ verdict: 'not met' })
    const running = createProcessPlantRuntime({ system: inverted })
    running.tick(1_000)
    expect(running.snapshot()).toBeDefined()
    const rows = processPlantReadRecord({ ...createPwrReferencePlantDefinition({ id: 'plant:stated' }), operatingPoint: { ...createPwrReferencePlantDefinition({ id: 'plant:stated' }).operatingPoint, parameterOverrides: { pressurizer: { reliefSetpointMPa: 16.1 } } } }).rows
    expect(rows.find(row => row.owner === 'order' && row.id === 'porv-open < pressurizer-relief-opening')).toMatchObject({ key: 'verdict', value: 'not met', class: 'unsourced' })
    // A verdict takes the weakest class of the two values that decide it: here the override's, not the statement's.
    expect(processPlantReadRecord(createPwrReferencePlantDefinition({ id: 'plant:stated' })).rows.filter(row => row.owner === 'order').every(row => row.value === 'met' && row.class === 'decided')).toBe(true)
  }, 120_000)

  test('an automation without an entry the order names cannot say', () => {
    const compiled = plant()
    const without = { ...compiled, automation: { ...compiled.automation, rules: compiled.automation.rules.filter(rule => rule.id !== 'reactor-turbine-trip') } }
    expect(statedOrderFindings(without, referenceSetpoints).find(finding => finding.above === 'p-9')).toMatchObject({ below: 'p-8', above: 'p-9', verdict: 'cannot say', why: 'p-9 has no value in force in this Plant' })
  })

  test('the template states none of them as well, and a template that did is refused', () => {
    const raw = rawTemplate as { components: Array<{ id: string; parameters?: Record<string, unknown> }> }
    expect(raw.components.find(component => component.id === 'pressurizer')!.parameters!.reliefSetpointMPa).toBeUndefined()
    expect(pwrReferenceTemplate.components.find(component => component.id === 'pressurizer')!.parameters).toMatchObject({ reliefSetpointMPa: 16.2, safetyValveSetpointMPa: 17.24, reliefRatedPressureMPa: 16.2, heaterCutoffLevelPercent: 17 })
    // A dotted key fills the object the template has: the relief valve's controller.
    const reliefValve = raw.components.find(component => component.id === 'steamGeneratorReliefValveA')!
    expect((reliefValve.parameters!.controller as Record<string, unknown>).setpoint).toBeUndefined()
    expect(pwrReferenceTemplate.components.find(component => component.id === 'steamGeneratorReliefValveA')!.parameters).toMatchObject({ controller: { setpoint: 7.86, measuredPath: 'sgA.pressureMPa' } })
    const twice = { ...raw, components: raw.components.map(component => component.id === 'pressurizer' ? { ...component, parameters: { ...component.parameters, reliefSetpointMPa: 16.2 } } : component) }
    expect(() => withStatedComponentValues(twice as never, referenceSetpoints)).toThrow('the template states pressurizer.reliefSetpointMPa as well')
  })

  test('the read record gives each stated row its class and file; an overridden one keeps its own', () => {
    const rows = processPlantReadRecord(createPwrReferencePlantDefinition({ id: 'plant:stated' })).rows
    const row = (id: string, key: string) => rows.find(entry => entry.id === id && entry.key === key)!
    expect(row('pressurizer', 'reliefSetpointMPa')).toMatchObject({ value: '16.2', source: 'stated in', class: 'decided', sites: [{ file: 'specs/reference-setpoints.ts' }] })
    expect(row('pzr-pressure-high-relief', 'condition.value')).toMatchObject({ value: '16.18', source: 'stated in', class: 'decided' })
    expect(row('pressurizer', 'reliefRatedPressureMPa')).toMatchObject({ source: 'graph', class: 'unsourced' })
    const definition = createPwrReferencePlantDefinition({ id: 'plant:stated' })
    const overridden = processPlantReadRecord({ ...definition, operatingPoint: { ...definition.operatingPoint, parameterOverrides: { pressurizer: { reliefSetpointMPa: 16.3 } } } }).rows
    expect(overridden.find(entry => entry.id === 'pressurizer' && entry.key === 'reliefSetpointMPa')).toMatchObject({ value: '16.3', source: 'scenario override', class: 'unsourced' })
  }, 120_000)

  test('the composite states them as decided properties, with where they are read and their order', () => {
    const library = read([processPlantLibraryRoot])
    const page = show(library, 'process-plant-pwr-reference-4-loop')
    for (const name of ['pressurizer-relief-opening', 'porv-open', 'porv-reseat']) expect(page).toContain(name)
    const composite = library.comps.get('process-plant-pwr-reference-4-loop')!
    expect(composite.props['pressurizer-relief-opening']!.stmts[0]).toMatchObject({ value: 16.2, unit: 'MPa', class: 'decided' })
    expect(composite.props['porv-open']!.stmts[0]).toMatchObject({ value: 16.18, unit: 'MPa', class: 'decided' })
  })
})
