// The reactive state of this page's update notice (UpdateNotice.svelte, embed/EmbedUpdateNotice.svelte): whether the
// page must reload, as its release watch (page-release.ts) reports it, and which placement shows the notice. Apart from
// the watch so that plain modules (a display's Run client) reach the watch without the Svelte compiler.

import type { StaleReason } from './release-watch.ts'

let stale = $state<StaleReason | null>(null)

/** The release watch's report (page-release.ts `onStale`): why the page must reload, or null. */
export const setReleaseStale = (reason: StaleReason | null): void => { stale = reason }

/** Whether this page must reload: its notice shows while it is. */
export const releaseStale = (): boolean => stale !== null

/** What the notice says: Leitbild was updated, or (the page's code unchanged) a part of it did not load. */
export const releaseNoticeText = (): string =>
  stale === 'part' ? 'Part of this page did not load. Reload to try again.' : 'Leitbild was updated. Reload to continue.'

/**
 * Where the page's notice stands (UpdateNotice.svelte): in the screen's lower-right corner where the map is out of
 * sight and windows fill the pane (as the alarm sound's toggle does), else in the status line, else (no Run page yet,
 * or another route) floating on its own. One shows at a time, the first of those that is mounted.
 */
export type NoticePlacement = 'corner' | 'inline' | 'floating'

const mountedNotices = $state<Record<NoticePlacement, number>>({ corner: 0, inline: 0, floating: 0 })

/** A notice at `placement` is mounted; returns its release, for when it unmounts. */
export const holdNotice = (placement: NoticePlacement): (() => void) => {
  mountedNotices[placement] += 1
  return () => { mountedNotices[placement] -= 1 }
}

/** Whether the notice at `placement` is the one that shows, while the page is stale. */
export const noticeShowsAt = (placement: NoticePlacement): boolean =>
  placement === 'corner' || (mountedNotices.corner === 0 && (placement === 'inline' || mountedNotices.inline === 0))
