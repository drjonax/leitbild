// One Run read for the pages of one browser that open the same Run at once (with shared-run-socket.ts): the screens
// of a framing site start together, and each joined the Run with its own read of the whole snapshot. The page that
// takes the read's lock first asks the server and passes the answer's text on a BroadcastChannel; a page that asked
// meanwhile takes that text instead of asking again. An answer counts only when its read began no earlier than
// SHARED_READ_SLACK_MS before the page asked, so a page that opens later reads the Run for itself.

import type { SharedRunSocketPorts } from './shared-run-socket.ts'

export type SharedReadPorts = Pick<SharedRunSocketPorts, 'channel' | 'lock'>

export const SHARED_READ_SLACK_MS = 1_000

type ReadMessage = { readonly kind: 'answer'; readonly text: string; readonly startedAt: number }

const isAnswer = (value: unknown): value is ReadMessage =>
  typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'answer'
  && typeof (value as { text?: unknown }).text === 'string' && typeof (value as { startedAt?: unknown }).startedAt === 'number'

/**
 * The text of a read named `name`: this page's own (`read`, which throws for a refusal), or another page's that began
 * while this one was asking. A refusal is never shared: the next page in line asks for itself.
 */
export const sharedRunRead = (config: {
  readonly name: string
  readonly read: () => Promise<string>
  readonly ports: SharedReadPorts
  readonly now?: () => number
}): Promise<string> => new Promise<string>((resolve, reject) => {
  const now = config.now ?? (() => Date.now())
  const askedAt = now()
  const channel = config.ports.channel(`leitbild-run-read:${config.name}`)
  const abort = new AbortController()
  let settled = false
  const finish = (outcome: () => void): void => {
    if (settled) return
    settled = true
    abort.abort()
    channel.onmessage = null
    channel.close()
    outcome()
  }
  channel.onmessage = (event): void => {
    const message = event.data
    if (isAnswer(message) && message.startedAt >= askedAt - SHARED_READ_SLACK_MS) finish(() => resolve(message.text))
  }
  config.ports.lock(`leitbild-run-read:${config.name}`, abort.signal, async () => {
    if (settled) return
    const startedAt = now()
    try {
      const text = await config.read()
      channel.postMessage({ kind: 'answer', text, startedAt } satisfies ReadMessage)
      finish(() => resolve(text))
    } catch (error) {
      finish(() => reject(error))
    }
  }).catch((error: unknown) => {
    if (!abort.signal.aborted) finish(() => reject(error))
  })
})
