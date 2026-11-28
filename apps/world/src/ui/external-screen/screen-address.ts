import { RESERVED_WORKSPACE } from '@leitbild/contracts'
import { EXTERNAL_RUN_ID_PATTERN } from '../../core/external-screens.ts'
import { liveSurfaceItems, lookUpLiveSurface, type LiveSurfaceItem, type LiveSurfaceView } from '../../scenarios/live-surfaces.ts'
import { themeFromAddress, type ThemeMode } from '../theme.ts'

// An external screen is the Run page another site frames on one of its
// screens: /workspaces/<reserved>/world/runs/run-ext-<name>?item=&view=&theme=.
// Its item and view are the curated list's neutral ids
// (scenarios/live-surfaces.json), which name the Scenario its Run is made
// from and the surface the page shows. Everything an external screen does
// differently starts from `readExternalScreen`.

export type ExternalScreen =
  | {
      readonly kind: 'screen'
      readonly item: LiveSurfaceItem
      readonly view: LiveSurfaceView
      /** The theme the address asks for; null follows the reader's own. */
      readonly theme: ThemeMode | null
    }
  | { readonly kind: 'refused'; readonly reason: string }

const runPage = new RegExp(`^/workspaces/${RESERVED_WORKSPACE.id}/world/runs/([^/]+)$`)

/**
 * Null for every page that is not an external screen: a Run of another Workspace, one that is not `run-ext-`, and
 * an external Run's page that names no item (Leitbild's own shell opening it with `surface=`, after a top-level open).
 */
export const readExternalScreen = (location: { readonly pathname: string; readonly search: string }, items: ReadonlyArray<LiveSurfaceItem> = liveSurfaceItems): ExternalScreen | null => {
  const run = location.pathname.match(runPage)?.[1]
  if (run === undefined || !EXTERNAL_RUN_ID_PATTERN.test(decodeURIComponent(run))) return null
  const query = new URLSearchParams(location.search)
  if (!query.has('item')) return null
  const found = lookUpLiveSurface(items, query.get('item'), query.get('view'))
  return found.kind === 'refused' ? found : { kind: 'screen', item: found.item, view: found.view, theme: themeFromAddress(location.search) }
}
