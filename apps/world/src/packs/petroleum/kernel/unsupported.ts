// Stub marker for interfaces fixed ahead of their bodies (SE, xbuild 2026-12-12-s2, unit `interfaces`). A stub throws
// this error, naming the unit that builds it, so a caller reaching unbuilt code stops with the reason, never a default.

/** Raised by a stub: `unsupported: <what> is built in <unit>`. */
export class UnsupportedError extends Error {
  readonly unit: string
  constructor(unit: string, what: string) {
    super(`unsupported: ${what} is built in ${unit}`)
    this.name = 'UnsupportedError'
    this.unit = unit
  }
}

/** Throws `UnsupportedError` for `unit` (e.g. `unsupported('code-line, case-RC-47')`). */
export const unsupported = (unit: string, what = 'this function'): never => {
  throw new UnsupportedError(unit, what)
}
