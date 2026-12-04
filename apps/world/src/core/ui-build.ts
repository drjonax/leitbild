// The UI World serves, named by the entry script each of its two pages loads (`index.html` the World page,
// `embed.html` the embed page): the build content-addresses every chunk (vite.config.ts), so an entry's name changes
// exactly when the code a page runs would change. World reads the names from its built pages once at start
// (api/served-ui.ts) and tells every page: in the realtime ready (api/realtime.ts) and in a header on a Run's presence
// (api/server.ts). A page compares the name with its own entry (ui/release/) and reloads, or says it must, when they
// differ. A World whose UI was never built serves no page and says that instead of a name (null in the ready,
// UI_EMBED_NONE in the header): a page that hears it runs a build World does not serve, like any other older page.

export interface UiBuild {
  /** The World page's entry script, as the page addresses it: `/assets/world/main-<hash>.js`. */
  readonly main: string
  /** The embed page's entry script: `/assets/world/embed-<hash>.js`. */
  readonly embed: string
}

/** The header on a Run's presence answer that names the embed page's entry script World serves, or says it serves none. */
export const UI_EMBED_HEADER = 'Leitbild-Ui-Embed'
/** The header's value where World serves no pages. */
export const UI_EMBED_NONE = 'none'

const entryPath = /^\/assets\/world\/[A-Za-z0-9_-]+\.js$/

export const isUiEntryPath = (value: unknown): value is string => typeof value === 'string' && entryPath.test(value)

/** A UI build as a message carries it; throws, naming `label`, when it is missing or malformed. */
export const parseUiBuild = (value: unknown, label: string): UiBuild => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`invalid ${label}: missing UI build`)
  const { main, embed } = value as Record<string, unknown>
  if (!isUiEntryPath(main) || !isUiEntryPath(embed)) throw new Error(`invalid ${label}: malformed UI build`)
  return { main, embed }
}

/** What a ready says World serves: its UI build, or null where it serves no pages; throws when it says neither. */
export const parseServedUi = (value: unknown, label: string): UiBuild | null =>
  value === null ? null : parseUiBuild(value, label)

/** What a presence answer's header says World serves as the embed page: its entry script, or null where it serves no pages; throws when it says neither. */
export const servedEmbedOf = (header: string | null, label: string): string | null => {
  if (header === UI_EMBED_NONE) return null
  if (!isUiEntryPath(header)) throw new Error(`${label} names no UI World serves: ${UI_EMBED_HEADER} is ${header ?? 'missing'}`)
  return header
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
