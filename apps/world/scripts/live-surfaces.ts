// Writes the list of external screens (src/scenarios/live-surfaces.generated.json) from the demo catalogue and the
// bundled Scenarios: `bun run scripts/live-surfaces.ts` in apps/world, after a catalogue or Scenario change.
import { join } from 'node:path'
import { catalogueLiveSurfaceItems } from '../src/scenarios/live-surfaces-catalogue.ts'

export const LIVE_SURFACES_GENERATED = join(import.meta.dir, '..', 'src', 'scenarios', 'live-surfaces.generated.json')

if (import.meta.main) {
  const items = catalogueLiveSurfaceItems()
  await Bun.write(LIVE_SURFACES_GENERATED, `${JSON.stringify(items, null, 2)}\n`)
  console.log(`${items.length} items written to ${LIVE_SURFACES_GENERATED}`)
}
