// A case's key results in the case receipt's form (NUM-03): structurally the gate runner's receipt key
// (gates/receipt.ts), which kernel/ may not import; a test parses kernel output with the receipt schema.

/** One element of a measured key: its error in the reference tolerance's terms (a fraction for a relative
 * tolerance, else the tolerance's unit). `imposed` marks an input of the run, not a solved value. */
export interface CaseKeyElement {
  readonly element?: string
  readonly fieldLifePoint?: string
  readonly error: number
  readonly imposed?: boolean
}

export type CaseKeyResult =
  | { readonly key: string; readonly status: 'measured'; readonly value: number; readonly elements: ReadonlyArray<CaseKeyElement> }
  | { readonly key: string; readonly status: 'absent'; readonly reason: string }
