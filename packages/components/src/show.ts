// The plain page of one component: presentation only, built from the model's answers.
import { find, lineage, num, resolve, str, type Answer, type Library } from './model.ts'

const fmt = (x: unknown): string => {
  if (num(x)) return String(+x.toPrecision(6))
  if (str(x)) return x
  if (!Array.isArray(x)) return JSON.stringify(x)
  if (x.some(Array.isArray)) return `${x.length} points`
  return x.length > 6 && x.every(num) ? `${x.length} numbers, ${fmt(Math.min(...x))} to ${fmt(Math.max(...x))}` : x.map(fmt).join(', ')
}
const said = (a: Answer) => fmt(a.value) + (a.unit && a.unit !== '1' ? (fmt(a.value).endsWith('points') ? ', in ' : ' ') + a.unit : '') + (a.range !== undefined ? ' ± ' + fmt(a.range) : '')

/** Each value, its unit, how it is known, who stated it, and notes; then a count of the weak spots among values in force. */
export function show(lib: Library, ref: string, digest = ''): string {
  const c = find(lib, ref)
  if (!c) return `There is no component "${ref}".\n`
  const chain = lineage(lib, c), uses = Object.entries(c.types).map(([n, t]) => `${n} (${t.is ?? '?'})`)
  const as = [...new Set(chain.flatMap(x => Object.keys(x.props)))].map(n => [n, resolve(lib, c, n)] as const)
  const rows = as.map(([n, a]) => {
    const under = a.trail.slice(1).map(t => /^(below|agrees|replaced|contested below), at ([^:]+): (.*) \(/.exec(t)).filter(m => !!m).map(m => `${m[1] === 'agrees' ? 'agrees with' : 'over'} ${m[3]} at ${m[2]}`)
    const notes = [...a.flags.filter(f => f !== 'contested'), ...under]
    if (a.status === 'contested') return [n, 'contested', '', '', a.trail.map(t => t.replace(/^contested at [^:]+: /, '')).join(' vs ')]
    if (a.status === 'unset') return [n, 'unset', '', '', '']
    const known = a.stmt!.class === 'unsourced' ? 'source unknown' : a.stmt!.class ?? 'not said'
    if (a.status !== 'value') notes.unshift(`${a.status.replaceAll('-', ' ')}: ${a.trail.at(-1)}`)
    return [n, said(a), known, a.from!, notes.join('; ')]
  })
  const head = ['Property', 'Value', 'How it is known', 'Stated by', 'Notes'], w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i]!.length)))
  const line = (r: string[]) => r.map((x, i) => x.padEnd(w[i]!)).join('  ').trimEnd()
  const ins = as.filter(([, a]) => a.status === 'value').map(([, a]) => a.stmt!), n = (p: (s: (typeof ins)[number]) => boolean) => ins.filter(p).length
  const count = (s: Answer['status']) => as.filter(([, a]) => a.status === s).length
  return [
    `${chain.find(x => x.label)?.label ?? c.id}  (${c.id})`,
    `is: ${chain.slice(1).map(x => x.id).join(' > ') || '-'}    serves as: ${[...new Set(chain.flatMap(x => x.roles))].join(', ') || '-'}${digest && `    digest: ${digest.slice(0, 16)}`}`,
    ...(uses.length ? ['', `Uses: ${uses.join(', ')}. Each has its own page: ${c.id}/<name>.`] : []),
    ...(rows.length ? ['', line(head), ...rows.map(line), '',
      `In force: ${ins.length} values; source unknown ${n(s => s.class === 'unsourced')}; invented ${n(s => s.class === 'invented')}; ` +
      `no range ${n(s => num(s.value) && s.range === undefined)}; by an agent, not checked ${n(s => s.made === 'agent' && !s.checked)}; ` +
      `unit unknown ${n(s => s.unit === '?')}. Not usable: unset ${count('unset')}; contested ${count('contested')}; out of limits ${count('out-of-limits')}; wrong unit ${count('wrong-unit')}.`] : []),
    '',
  ].join('\n')
}
