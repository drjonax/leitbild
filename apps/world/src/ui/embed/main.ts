import { mount } from 'svelte'
import { parseEmbeddedViewFragment } from '@leitbild/contracts'
import { configureActiveRoleSet, initialRoleSet, roleSetStorageKey } from '../roles/role-session.ts'
import { configureActiveWorkspace } from '../workspace-context.ts'
import EmbeddedView from './EmbeddedView.svelte'
import EmbedUpdateNotice from './EmbedUpdateNotice.svelte'
import { EMBED_LOOK_EVERY_MS, startPageRelease } from '../release/page-release.ts'
import { setReleaseStale } from '../release/release-notice.svelte.ts'
import { applyTheme, themeAfterStorageChange, themeFromAddress } from '../theme.ts'
import './embed.css'

const target = document.getElementById('view')
if (!target) throw new Error('missing #view mount point')

// This module's own address is the embed page's entry script, which the page's HTML names until a release (ui/release/).
// Framed by a World page, the view leaves its release to that page; otherwise it reads its HTML once a minute, as it
// has no live connection whose loss would tell it of a release, and its notice says when it must reload.
startPageRelease(import.meta.url, setReleaseStale, EMBED_LOOK_EVERY_MS)
mount(EmbedUpdateNotice, { target: document.body })

// The embedding page stores the theme choice; follow it live. A page whose address names its theme (a display an
// external screen frames) follows the choice made on a screen, every other the reader's own (theme.ts).
// OpenBridge "night" is a dark-adaptation palette; dusk suits a dark screen.
const addressTheme = themeFromAddress(location.search)
window.addEventListener('storage', event => {
  const theme = themeAfterStorageChange(event, addressTheme)
  if (theme === null) return
  applyTheme(theme)
  document.documentElement.dataset.obcTheme = theme === 'dark' ? 'dusk' : 'day'
})

const workspaceFromPath = (): string => {
  const match = location.pathname.match(/^\/workspaces\/([^/]+)\/world\/embed\//)
  if (!match) throw new Error(`Embedded view route is malformed: ${location.pathname}`)
  return decodeURIComponent(match[1]!)
}

try {
  const envelope = parseEmbeddedViewFragment(location.hash)
  const workspaceId = workspaceFromPath()
  if (envelope.subject.workspaceId !== workspaceId) throw new Error('Embedded view subject belongs to another Workspace')
  configureActiveWorkspace(envelope.subject.workspaceId)
  // A Run that declares roles answers only a screen that plays one: a view of it plays this tab's role set, as the
  // World frame that chose it does (role-session.ts: the frame's query, else the tab's stored set).
  if (envelope.subject.type === 'world.simulation-run') configureActiveRoleSet(initialRoleSet({ search: location.search, storage: sessionStorage, key: roleSetStorageKey(workspaceId, envelope.subject.id) }))
  mount(EmbeddedView, { target, props: { envelope } })
} catch (error) {
  // The view cannot start; say so in place instead of showing an empty frame.
  target.className = 'embed-failure'
  target.textContent = `This view cannot be shown: ${error instanceof Error ? error.message : String(error)}`
}
