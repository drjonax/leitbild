import { expect, mock, test } from 'bun:test'
import { join } from 'node:path'

// Component library programme, step 8: a Plant on the native engine is solved by its engine, not by the TS solver that
// reads the plant library, so its model identity holds no library defaults and never reads the library: a library that
// does not read clean (here, one that refuses every read) cannot refuse it. A TS Plant's identity does read it.

test('a native-engine Plant\'s model identity does not read the TS plant library', async () => {
  mock.module(join(import.meta.dir, '../src/packs/process-plant/runtime/kind-defaults.ts'), () => ({
    kindDefaultsOf: () => { throw new Error('the plant library does not read clean') },
  }))
  const { processPlantModelDigest, readableKindDefaults } = await import('../src/packs/process-plant/model-identity.ts')
  const graph = { components: [{ id: 'core', kind: 'nativeReactorCore', parameters: {} }], variables: [] } as never
  expect(readableKindDefaults(graph, 'native')).toEqual({})
  expect(processPlantModelDigest('source', graph, 'native')).toMatch(/^[0-9a-f]{64}$/u)
  expect(() => processPlantModelDigest('source', { ...(graph as object) } as never, 'ts')).toThrow('does not read clean')
})
