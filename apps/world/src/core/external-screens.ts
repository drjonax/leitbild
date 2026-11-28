import { RESERVED_WORKSPACE } from '@leitbild/contracts'

// Other sites show Runs of the reserved Workspace on their own screens: each
// screen is a frame of one Run page (`/workspaces/<reserved>/world/runs/run-ext-…`).
// These are the sites allowed to frame those pages, and the only parents a
// framed page greets (ui/external-screen/greeting.ts). The list is a constant
// here, not a setting: the server's frame-ancestors and the page's greeting
// read the same words.

/** CSP source expressions of the sites that may frame an external screen's page, besides Leitbild itself. */
export const SCREEN_PARENT_SOURCES = ['https://synergon.mightwork.ai', 'http://127.0.0.1:*', 'http://localhost:*'] as const

/** A Run another site shows: `run-ext-` and 26 base32 characters of the name that site derived. */
export const EXTERNAL_RUN_ID_PATTERN = /^run-ext-[a-z2-7]{26}$/

const framedPage = new RegExp(`^/workspaces/${RESERVED_WORKSPACE.id}/world/(?:runs/run-ext-[a-z2-7]{26}|embed/.*)$`)

/**
 * The frame-ancestors directive for a page World serves: the reserved
 * Workspace's external Run pages, and the display pages they frame (every
 * ancestor is checked), may be framed by the listed sites; every other page
 * only by Leitbild.
 */
export const frameAncestorsFor = (pathname: string): string =>
  framedPage.test(pathname) ? `frame-ancestors 'self' ${SCREEN_PARENT_SOURCES.join(' ')}` : "frame-ancestors 'self'"

const loopbackHosts = new Set(['127.0.0.1', 'localhost'])

/** Whether an origin matches one of SCREEN_PARENT_SOURCES exactly as a browser would match the CSP source. */
export const isScreenParentOrigin = (origin: string): boolean => {
  let url: URL
  try { url = new URL(origin) } catch { return false }
  if (url.origin !== origin) return false
  if (url.protocol === 'https:' && url.port === '') return SCREEN_PARENT_SOURCES.includes(url.origin as typeof SCREEN_PARENT_SOURCES[number])
  return url.protocol === 'http:' && loopbackHosts.has(url.hostname)
}

/**
 * The sentences World's limits refuse an external screen with (simulation-runs/shared-screens.ts). They are written
 * for the person at the screen, so the page passes them on to the site as they are; every other failure is said in a
 * plain sentence of its own (ui/external-screen/refusal-text.ts), never as a raw error.
 */
export const SHARED_SCREENS_SENTENCES = Object.freeze({
  full: 'All shared screens are in use. Try again in a minute.',
  rateLimited: 'Too many new shared screens from this address. Try again later.',
  realtimeOnly: 'Shared screens play in real time only: background execution and maximum pace are not available in this Workspace.',
})
