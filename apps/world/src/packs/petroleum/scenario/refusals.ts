// Refusal form and owner waivers, shared by item expansion and the whole-field check.
import { z } from 'zod'
import { petroleumPackId, type PetroleumConfig, type PlatformPackData } from './model.ts'

export interface Refusal {
  readonly code: string
  /** The page's rule (AR-nn), or undefined for the run's own construction refusals, which no waiver can name. */
  readonly rule: string | undefined
  readonly itemId: string
  readonly field: ReadonlyArray<string>
  /** The message after the `<code>: ` prefix. */
  readonly reason: string
}

type Waived = PlatformPackData['fieldCheck']['waived'][number]

export interface WaiverPartition {
  readonly refused: ReadonlyArray<Refusal>
  readonly waived: ReadonlyArray<Waived>
}

// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const refusalIssue = (refusal: Refusal) => ({
  code: 'custom' as const,
  path: ['packs', petroleumPackId, 'items', refusal.itemId, ...refusal.field],
  message: `${refusal.code}: ${refusal.reason}`,
  params: { code: refusal.code },
})

/** One `z.ZodError` with every refusal, in the page's form. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const refusalError = (refusals: ReadonlyArray<Refusal>): z.ZodError => new z.ZodError(refusals.map(refusalIssue))

/** Owner waivers (owner Q2; instance scope D-19) turn a named refusal into a recorded, evaluated breach; all others stay refusals. */
// spec: field/assembly-rules.md#refusal-register
export const applyWaivers = (refusals: ReadonlyArray<Refusal>, config: PetroleumConfig): WaiverPartition => {
  const waiverFor = (refusal: Refusal) =>
    config.ownerWaivers.find(waiver => refusal.rule !== undefined && waiver.code === refusal.code && waiver.rule === refusal.rule
      && (waiver.plantId === undefined || waiver.plantId === refusal.itemId))
  const refused: Refusal[] = []
  const waived: Waived[] = []
  for (const refusal of refusals) {
    const waiver = waiverFor(refusal)
    if (waiver === undefined || refusal.rule === undefined) refused.push(refusal)
    else {
      waived.push({
        code: refusal.code, rule: refusal.rule, plantId: refusal.itemId, scope: waiver.plantId === undefined ? 'field' : 'instance',
        message: `${refusal.code}: ${refusal.reason}`, decision: waiver.decision,
      })
    }
  }
  return { refused, waived }
}

/** SE-29: a waiver that waived no refusal of the field (S2 now covers it, or its plantId names no platform) refuses the
 * configuration with the run's code `waiver_unused`, which no waiver can name; one issue per such waiver. */
// spec: field/assembly-rules.md#refusal-register
export const unusedWaiverIssues = (config: PetroleumConfig, waived: ReadonlyArray<Waived>) =>
  config.ownerWaivers.flatMap((waiver, index) => waived.some(entry => entry.code === waiver.code && entry.rule === waiver.rule
    && (waiver.plantId === undefined ? entry.scope === 'field' : entry.scope === 'instance' && entry.plantId === waiver.plantId))
    ? []
    : [{
        code: 'custom' as const,
        path: ['packs', petroleumPackId, 'config', 'ownerWaivers', index],
        message: `waiver_unused: the ${waiver.rule} waiver of ${waiver.code}${waiver.plantId === undefined ? '' : ` for ${waiver.plantId}`} waives no refusal of this field; remove it`,
        params: { code: 'waiver_unused' },
      }])
