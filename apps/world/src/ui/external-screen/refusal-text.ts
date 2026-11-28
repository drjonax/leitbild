import { SHARED_SCREENS_SENTENCES } from '../../core/external-screens.ts'
import type { StartupStepId } from '../startup.ts'

// What an external screen tells the site framing it when it cannot show its view: one plain sentence for the
// person at the screen. Raw errors (a failed request's text, a tile address, an internal id) stay in Leitbild's own
// pane and log; only World's limit sentences, written for people, pass through as they are.

const passedOn = new Set<string>(Object.values(SHARED_SCREENS_SENTENCES))

const stepSentences: Readonly<Record<StartupStepId, string>> = {
  route: 'Leitbild could not open this screen.',
  interface: 'Leitbild could not open this screen.',
  'simulation-run': 'Leitbild could not open the simulation for this screen.',
  snapshot: 'Leitbild could not load the simulation for this screen.',
  map: 'The map could not load its tiles.',
  objects: 'Leitbild could not load the simulation for this screen.',
  realtime: 'Leitbild lost its live connection to the simulation.',
  ready: 'Leitbild could not open this screen.',
}

/** The sentence for a start that failed at `step` with `error`. */
export const startRefusal = (step: StartupStepId, error: string | undefined): string =>
  error !== undefined && passedOn.has(error) ? error : stepSentences[step]

/** The sentence for what the screen's view cannot show. */
export const viewRefusal = (what: 'display' | 'surface'): string =>
  what === 'display' ? 'This display could not be shown.' : 'This view is not available in this simulation.'
