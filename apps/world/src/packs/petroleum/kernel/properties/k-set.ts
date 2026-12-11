// The K-value set the online split reads (NUM). At F0 it is the per-state set of the S1 property table at a split
// node's (p, T) (D-17, repin-3; k-table.ts); the split itself stays online (split.ts).

export interface KSet {
  /** The phase (or outlet) each row of K belongs to. */
  readonly outletIds: ReadonlyArray<string>
  readonly reference: number
  /** K[j][i] = x_j,i / x_ref,i; K[reference] is all ones. Zero where phase j holds none of component i. */
  readonly K: ReadonlyArray<Float64Array>
  /** Components the reference phase holds none of, carried wholly by the one phase that holds them (e.g. Na+, Cl-). */
  readonly carried: ReadonlyMap<number, number>
}

/** A state the model may not evaluate: the step stops and the event is published (phase-properties, No fallback). */
export class ValidityEvent extends Error {
  readonly reasonId: string
  constructor(reasonId: string, message: string) {
    super(`validity: ${reasonId}: ${message}`)
    this.name = 'ValidityEvent'
    this.reasonId = reasonId
  }
}
