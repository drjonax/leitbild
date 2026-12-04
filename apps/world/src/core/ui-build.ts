// The UI World serves, named by the entry script each of its two pages loads (`index.html` the World page,
// `embed.html` the embed page): the build content-addresses every chunk (vite.config.ts), so an entry's name changes
// exactly when the code a page runs would change. World reads the names from its built pages once at start
// (api/served-ui.ts) and tells every page: in the realtime ready (api/realtime.ts) and in a header on a Run's presence
// (api/simulation-run-routes.ts). A page compares the name with its own entry (ui/release/) and reloads, or says it
// must, when they differ.

export interface UiBuild {
  /** The World page's entry script, as the page addresses it: `/assets/world/main-<hash>.js`. */
  readonly main: string
  /** The embed page's entry script: `/assets/world/embed-<hash>.js`. */
  readonly embed: string
}

/** The header on a Run's presence answer that names the embed page's entry script World serves. */
export const UI_EMBED_HEADER = 'Leitbild-Ui-Embed'

const entryPath = /^\/assets\/world\/[A-Za-z0-9_-]+\.js$/

export const isUiEntryPath = (value: unknown): value is string => typeof value === 'string' && entryPath.test(value)

/** A UI build as a message carries it; throws, naming `label`, when it is missing or malformed. */
export const parseUiBuild = (value: unknown, label: string): UiBuild => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`invalid ${label}: missing UI build`)
  const { main, embed } = value as Record<string, unknown>
  if (!isUiEntryPath(main) || !isUiEntryPath(embed)) throw new Error(`invalid ${label}: malformed UI build`)
  return { main, embed }
}

/** The one module script a built page names; throws when it names none, several, or one outside assets/world. */
export const entryScriptOf = (html: string, page: string): string => {
  const sources = [...html.matchAll(/<script\b[^>]*>/g)]
    .map(match => match[0])
    .filter(tag => /\btype="module"/.test(tag))
    .map(tag => tag.match(/\bsrc="([^"]+)"/)?.[1])
  if (sources.length !== 1) throw new Error(`${page} names ${sources.length} module scripts; a built page names exactly one`)
  const source = sources[0]
  if (!isUiEntryPath(source)) throw new Error(`${page} names no built entry script under /assets/world: ${source ?? 'no src'}`)
  return source
}
