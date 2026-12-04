import type { ServedPage } from './release-watch.ts'

// Which entry script a page's HTML names, as a reload of the page would load it (release-watch.ts). A built page
// names exactly one module script, its entry chunk, and the entry module reads its own address as that chunk's URL
// (tests/built-ui-scan.test.ts). A development page names the entry module itself beside Vite's client. So the page
// runs what its HTML names when one of the HTML's module scripts is the page's own entry.

/** The module scripts an HTML text names, each as the path of its address resolved against `base`. */
export const moduleScriptPaths = (html: string, base: string): ReadonlyArray<string> => [...html.matchAll(/<script\b[^>]*>/g)]
  .map(match => match[0])
  .filter(tag => /\btype=["']module["']/.test(tag))
  .flatMap(tag => {
    const source = /\bsrc=["']([^"']+)["']/.exec(tag)?.[1]
    return source === undefined ? [] : [new URL(source, base).pathname]
  })

/**
 * What the HTML `html`, read from `base`, says to a page whose entry is at `ownEntry` (a path): `own`, it names that
 * entry; `other`, it names other module scripts; `unread`, it names none, so it is not the page's HTML.
 */
export const servedPageOf = (html: string, base: string, ownEntry: string): ServedPage => {
  const scripts = moduleScriptPaths(html, base)
  if (scripts.length === 0) return 'unread'
  return scripts.includes(ownEntry) ? 'own' : 'other'
}
