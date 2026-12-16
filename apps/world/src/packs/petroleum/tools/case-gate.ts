// Opt-in gate for the pack's case tests (xbuild *5. Cases*, case-<RC>: a case test runs only with PETROLEUM_CASE_TESTS=1).
import { describe } from 'bun:test'

/** True when the case tests are switched on for this process. */
export const caseTestsOn = process.env.PETROLEUM_CASE_TESTS === '1'

/** `describe` for a case test: skipped, and reported as skipped, unless PETROLEUM_CASE_TESTS=1. */
export const describeCase = describe.skipIf(!caseTestsOn)
