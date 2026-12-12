import { join } from 'node:path'
import { read, resolve, type Library } from '@shared/components'

/**
 * The plant library's kind defaults (component library programme, step 8): the number a kind's parameter takes where a
 * component does not state it, stated in library/<kind>/defaults.toml with its class and evidence, never in solver
 * code. The solver reads them here, by the component's kind (libraryParameterNumber in component-helpers.ts). The
 * library is read once, the first time a default is asked for; a library that does not check clean, or a default that
 * is not one number, is refused then.
 */

export interface KindDefault {
  readonly value: number
  readonly class: string
  readonly evidence: string
  /** The file that states it, under the library root. */
  readonly file: string
}

/** A kind's folder name in the plant library: small letters, digits and hyphens. */
export const libraryName = (name: string): string => name.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').replace(/([A-Z])([A-Z][a-z])/gu, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')

export const processPlantLibraryRoot = join(import.meta.dir, '..', 'library')
/** The hand-authored file of a kind's folder that states its defaults. */
export const kindDefaultsFile = 'defaults.toml'

let loaded: ReadonlyMap<string, ReadonlyMap<string, KindDefault>> | undefined

const load = (library: Library): ReadonlyMap<string, ReadonlyMap<string, KindDefault>> => {
  const errors = library.findings.filter(finding => finding.level === 'error')
  if (errors.length > 0) throw new Error(`the plant library does not read clean: ${errors.map(finding => `${finding.where}: ${finding.text}`).join('; ')}`)
  const out = new Map<string, Map<string, KindDefault>>()
  for (const [id, component] of library.comps) {
    if (!component.files.some(file => file.endsWith(`/${kindDefaultsFile}`))) continue
    const table = new Map<string, KindDefault>()
    for (const name of Object.keys(component.props)) {
      const answer = resolve(library, component, name)
      if (answer.status === 'unset') continue
      if (answer.status !== 'value' || typeof answer.value !== 'number' || !Number.isFinite(answer.value)) throw new Error(`plant library ${id}: default ${name} is not one number (${answer.status}: ${answer.trail.join('; ')})`)
      table.set(name, { value: answer.value, class: String(answer.stmt?.class ?? ''), evidence: String(answer.stmt?.evidence ?? ''), file: String(answer.stmt?.file ?? '') })
    }
    out.set(id, table)
  }
  return out
}

/** Every kind's defaults, by library name. */
export const processPlantKindDefaults = (): ReadonlyMap<string, ReadonlyMap<string, KindDefault>> => loaded ??= load(read([processPlantLibraryRoot]))

const byKind = new Map<string, ReadonlyMap<string, KindDefault>>()
const none: ReadonlyMap<string, KindDefault> = new Map()

/** A kind's defaults by key, by its code name; none for a kind the library gives no default. */
export const kindDefaultsOf = (kind: string): ReadonlyMap<string, KindDefault> => {
  let found = byKind.get(kind)
  if (found === undefined) byKind.set(kind, found = processPlantKindDefaults().get(libraryName(kind)) ?? none)
  return found
}

/** A kind's default for a key; a kind or key the library gives no default is refused. */
export const kindDefault = (kind: string, key: string): KindDefault => {
  const found = kindDefaultsOf(kind).get(key)
  if (found === undefined) throw new Error(`the plant library states no default ${key} for kind ${kind} (library/${libraryName(kind)}/${kindDefaultsFile})`)
  return found
}
