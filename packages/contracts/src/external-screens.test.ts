import { expect, test } from 'bun:test'
import { RESERVED_WORKSPACE, workspaceIdSchema } from './index.ts'

test('the reserved Workspace has a fixed, valid id and its own name', () => {
  expect(RESERVED_WORKSPACE.id).toBe(workspaceIdSchema.parse('ff425285-7069-458c-82f1-da40271b0d35'))
  expect(RESERVED_WORKSPACE.name).toBe('External screens')
  expect(Object.isFrozen(RESERVED_WORKSPACE)).toBe(true)
})
