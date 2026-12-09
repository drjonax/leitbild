import { describe, expect, test } from 'bun:test'
import { read, show } from '@shared/components'
import { compileProcessPlant, createPwrReferencePlantDefinition } from '../src/packs/process-plant/index.ts'
import { processPlantLibraryRoot } from '../src/packs/process-plant/library.ts'
import { processPlantReadRecord } from '../src/packs/process-plant/read-record.ts'
import { assertStatedOrderHolds, valuesAt } from '../src/packs/process-plant/stated-values.ts'
import { referenceSetpoints, setpoint } from '../src/packs/process-plant/specs/reference-setpoints.ts'
import { pwrReferenceTemplate, withStatedComponentValues } from '../src/packs/process-plant/specs/pwr-reference-template.ts'
import rawTemplate from '../src/packs/process-plant/specs/pwr-reference-template.graph.json'

// Component library programme, step 8: the reference PWR's trip and relief setpoints are stated once each, with the
// class "decided" and evidence, read from there by the graph and the I&C, and ordered; the Pack refuses a Plant whose
// values in force break the order.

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
    expect(at('main-steam-safety-valves-opening')).toEqual([8.27, 8.27, 8.27, 8.27])
    expect(at('steam-generator-low-low-level-reactor-trip')).toEqual([20, 20, 20, 20])
    for (const entry of Object.values(referenceSetpoints.values)) expect(entry.class).toBe('decided')
    expect(() => assertStatedOrderHolds(compiled, referenceSetpoints)).not.toThrow()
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

  test('a value in force that breaks the order refuses the Plant; one that keeps it does not', () => {
    expect(() => plant(4, { pressurizer: { reliefSetpointMPa: 16.1 } })).toThrow('process plant stated order broken: porv-open (pzr-pressure-high-relief, 16.18) must stand below pressurizer-relief-opening (pressurizer, 16.1)')
    expect(() => plant(4, { pressurizer: { safetyValveSetpointMPa: 16.5 } })).toThrow('high-pressure-reactor-trip (pzr-pressure-high-reactor-trip, 16.55) must stand below pressurizer-safety-valves-opening (pressurizer, 16.5)')
    expect(() => plant(4, { safetyInjectionBlockLogic: { p11PressureMPa: 12.5 } })).toThrow('safety-injection-low-pressure')
    expect(plant(4, { pressurizer: { reliefSetpointMPa: 16.3 } }).id).toBe('plant:stated')
  })

  test('the template states none of them as well, and a template that did is refused', () => {
    const raw = rawTemplate as { components: Array<{ id: string; parameters?: Record<string, unknown> }> }
    expect(raw.components.find(component => component.id === 'pressurizer')!.parameters!.reliefSetpointMPa).toBeUndefined()
    expect(pwrReferenceTemplate.components.find(component => component.id === 'pressurizer')!.parameters).toMatchObject({ reliefSetpointMPa: 16.2, safetyValveSetpointMPa: 17.24, reliefRatedPressureMPa: 16.2 })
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
