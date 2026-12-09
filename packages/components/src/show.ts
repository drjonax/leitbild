// The plain page of one component: presentation only, built from the model's answers.
import { convert, declOf, find, lineage, num, resolve, str, type Answer, type Library } from './model.ts'
import { assembly } from './parts.ts'
import { body, carried } from './sections.ts'

const fmt = (x: unknown): string => {
  if (num(x)) return String(+x.toPrecision(6))
  if (str(x)) return x
  if (!Array.isArray(x)) return JSON.stringify(x)
  if (x.some(Array.isArray)) return `${x.length} points`
  return x.length > 6 && x.every(num) ? `${x.length} numbers, ${fmt(Math.min(...x))} to ${fmt(Math.max(...x))}` : x.map(fmt).join(', ')
}
const said = (a: Answer) => fmt(a.value) + (a.unit && a.unit !== '1' ? (fmt(a.value).endsWith('points') ? ', in ' : ' ') + a.unit : '') + (a.range !== undefined ? ' ± ' + fmt(a.range) : '')

/** Limits and notes go on lines of their own below a row, notes wrapped at this width, so the page reads on a normal screen. */
const WIDTH = 100
const wrap = (notes: string) => notes.split(' ').reduce((ls, w) => (ls.at(-1)!.length + w.length < WIDTH - 5 ? ls[ls.length - 1] += ` ${w}` : ls.push(w), ls), [''])
  .map(l => '    ' + l.trim())
/** Each value, its unit, how it is known and the file that states it, with its limits (an angle also in degrees) and notes
 *  below; then a count of the weak spots among values in force. */
export function show(lib: Library, ref: string, digest = ''): string {
  const c = find(lib, ref)
  if (!c) return `There is no component "${ref}".\n`
  const chain = lineage(lib, c), uses = Object.entries(c.types).map(([n, t]) => `${n} (${t.is ?? '?'})`)
  const as = [...new Set(chain.flatMap(x => Object.keys(x.props)))].map(n => [n, resolve(lib, c, n)] as const)
  const rows = as.map(([n, a]) => {
    const under = a.trail.slice(1).map(t => /^(below|agrees|replaced|contested below),? at ([^:]+): (.*) \(([^,()]*), ([^()]*)\)$/.exec(t)).filter(m => !!m)
      .map(m => m[1] === 'agrees' ? `agrees with ${m[3]} at ${m[2]}` : m[1] === 'replaced' ? `replaces ${m[3]} (${m[4]}, ${m[5]!.split('/').pop()})` : `over ${m[3]} (${m[4]}) at ${m[2]}`)
    const notes = [...a.flags.filter(f => f !== 'contested'), ...under]
    const d = declOf(lib, c, n), lim = d?.allowed, u = d?.unit && d.unit !== '1' ? ` ${d.unit}` : ''
    const deg = lim && d!.unit !== 'deg' && lib.words.units[d!.unit ?? '']?.of === 'angle' ? lim.map(x => convert(lib.words, x, d!.unit!, 'deg')) : []
    const below = [...(lim ? [`allowed ${fmt(lim[0])} to ${fmt(lim[1])}${u}${deg.every(num) && deg.length ? ` (${+(deg[0] as number).toPrecision(4)}° to ${+(deg[1] as number).toPrecision(4)}°)` : ''}`] : [])]
    if (a.status === 'contested') return [[n, 'contested', '', ''], [...below, a.trail.map(t => t.replace(/^contested at [^:]+: /, '')).join(' vs ')]]
    if (a.status === 'unset') return [[n, 'unset', '', ''], below]
    const known = a.stmt!.class === 'unsourced' ? 'source unknown' : a.stmt!.class ?? 'not said', file = a.stmt!.file.split('/').pop()!
    if (a.status !== 'value') notes.unshift(`${a.status.replaceAll('-', ' ')}: ${a.trail.at(-1)}`)
    return [[n, said(a), known, a.from === c.id ? file : `${a.from}: ${file}`], [...below, ...(notes.length ? [notes.join('; ')] : [])]]
  }) as [string[], string[]][]
  const head = ['Property', 'Value', 'How it is known', 'Stated in'], w = head.map((h, i) => Math.max(h.length, ...rows.map(([r]) => r[i]!.length)))
  const line = (r: string[]) => r.map((x, i) => x.padEnd(w[i]!)).join('  ').trimEnd()
  const ins = as.filter(([, a]) => a.status === 'value').map(([, a]) => a.stmt!), n = (p: (s: (typeof ins)[number]) => boolean) => ins.filter(p).length
  const count = (s: Answer['status']) => as.filter(([, a]) => a.status === s).length
  return [
    `${chain.find(x => x.label)?.label ?? c.id}  (${c.id})`,
    `is: ${chain.slice(1).map(x => x.id).join(' > ') || '-'}    serves as: ${[...new Set(chain.flatMap(x => x.roles))].join(', ') || '-'}${digest && `    digest: ${digest.slice(0, 16)}`}`,
    ...(uses.length ? ['', `Uses: ${uses.join(', ')}. Each has its own page: ${c.id}/<name>.`] : []),
    ...(rows.length ? ['', line(head), ...rows.flatMap(([r, below]) => [line(r), ...below.flatMap(wrap)]), '',
      `In force: ${ins.length} values; source unknown ${n(s => s.class === 'unsourced')}; invented ${n(s => s.class === 'invented')}; ` +
      `no range ${n(s => num(s.value) && s.range === undefined)}; by an agent, not checked ${n(s => s.made === 'agent' && !s.checked)}; unit unknown ${n(s => s.unit === '?')}.`,
      `Not usable: unset ${count('unset')}; contested ${count('contested')}; out of limits ${count('out-of-limits')}; wrong unit ${count('wrong-unit')}.`] : []),
    ...sections(lib, c.id),
    '',
  ].join('\n')
}

/** Frames, then one line per port (its values are properties above) and per shape, the parts (each named, up to twelve)
 *  and connections, and what other apps carry. */
function sections(lib: Library, ref: string): string[] {
  const a = assembly(lib, ref), parts = Object.entries(a.parts), joins = Object.keys(a.connections).length
  const each = parts.map(([n, p]) => `${n}${p.is || p.optional ? ` (${[p.is, p.optional && 'optional'].filter(x => x).join(', ')})` : ''}`)
  const b = body(lib, ref), frames = Object.values(b.frames), joints = frames.filter(f => f.joint).length, carry = Object.entries(carried(lib, ref))
  const lines = [
    frames.length && `Frames: ${frames.length}${joints ? `, ${joints} of them joints` : ''}.`,
    ...Object.entries(b.ports).map(([n, p]) => `Port ${n}: ${[p.kind, p.dir, ...((p.count ?? 1) > 1 ? [`${p.count} places`] : []), ...Object.entries(p.values).map(([k, x]) => `${k} is ${x}`)].join(', ')}.`),
    ...Object.entries(b.shape).map(([n, s]) => `Shape ${n}: ${s.purpose}, ${s.how}, ${s.file}, ${String(s.checksum).slice(0, 19)}….`),
    parts.length && `Parts: ${parts.length > 12 ? `${parts.length}, of ${new Set(parts.flatMap(([, p]) => p.is ? [p.is] : [])).size} types` : each.join(', ')}.`,
    joins && `Connections: ${joins}.`,
    carry.length && `Carried for other apps, not read here: ${carry.map(([o, k]) => `${o} ${k}`).join(', ')}.`,
  ].filter(x => !!x) as string[]
  return lines.length ? ['', ...lines] : []
}
