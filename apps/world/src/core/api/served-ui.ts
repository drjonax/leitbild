import { join, resolve } from 'node:path'
import { entryScriptOf, type UiBuild } from '../ui-build.ts'

/** Where World's built UI lies (vite.config.ts outDir), as World serves it. */
export const builtUiPath = resolve(import.meta.dir, '../../ui/dist')

const uiPages = ['index.html', 'embed.html'] as const

/**
 * The UI build World serves from `distPath`, read once at start. Null where nothing is built there (a checkout whose
 * UI was never built serves no page, and World says so wherever it would name its build); throws when only one of the
 * two pages is there or a page names no entry script.
 */
export const readServedUiBuild = async (distPath: string): Promise<UiBuild | null> => {
  const files = uiPages.map(page => Bun.file(join(distPath, page)))
  const present = await Promise.all(files.map(file => file.exists()))
  if (present.every(exists => !exists)) return null
  const missing = uiPages.filter((_, index) => !present[index])
  if (missing.length > 0) throw new Error(`World's built UI in ${distPath} lacks ${missing.join(' and ')}; build it again (bun run build:ui)`)
  const [main, embed] = await Promise.all(files.map(async (file, index) => entryScriptOf(await file.text(), uiPages[index]!)))
  return { main: main!, embed: embed! }
}
