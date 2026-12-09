// bun cli.ts check <name> [--complete] --lib <root> ...    faults, one per line; exit 1 on an error
// bun cli.ts show <name> --lib <root> ...                  the plain page
// bun cli.ts resolve <name> <property> --lib <root> ...    the value in force and its trail
// bun cli.ts release <name> --lib <root> ...               its release: digest, lock and files; refused on an error
import { carried, check, digest, packageDigest, read, release, resolve, show, type Finding } from './src/index.ts'

const args = process.argv.slice(2), roots: string[] = [], words: string[] = []
const usage = () => { console.log('usage: bun cli.ts check <name> [--complete] | show <name> | resolve <name> <property> | release <name>, then --lib <root> ...'); process.exit(2) }
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--lib') { if (!args[i + 1] || args[i + 1]!.startsWith('--')) usage(); roots.push(args[++i]!) }
  else if (args[i] === '--complete') continue
  else if (args[i]!.startsWith('--')) usage()
  else words.push(args[i]!)
}
const [cmd, ref, prop] = words
if (!ref || !roots.length || !(cmd === 'check' || cmd === 'show' || cmd === 'release' || (cmd === 'resolve' && prop))) usage()
const lib = read(roots)
if (cmd === 'release') {
  const r = release(lib, ref!, { package: packageDigest() })
  if (Array.isArray(r)) { for (const x of r) console.log(`${x.level}  ${x.where}  ${x.text}`); console.log('not released: fix the errors first'); process.exit(1) }
  console.log(`${r.id} ${r.digest}`)
  for (const [t, d] of Object.entries(r.lock)) console.log(`  lock  ${t} ${d}`)
  for (const [f, c] of Object.entries(r.files)) console.log(`  file  ${f} ${c || '(no checksum)'}`)
  process.exit(0)
}
if (cmd === 'show') { process.stdout.write(show(lib, ref!, digest(lib, ref!))); process.exit(digest(lib, ref!) ? 0 : 1) }
if (cmd === 'resolve') { const a = resolve(lib, ref!, prop!); console.log(a.status, a.value !== undefined ? JSON.stringify(a.value) : '', a.unit ?? ''); for (const t of a.trail) console.log('  ' + t); for (const f of a.flags) console.log('  flag: ' + f); process.exit(a.status === 'no-such-component' ? 1 : 0) }
const general = lib.findings.filter(f => !f.where.includes('/') || f.where.endsWith('/library.toml') || (f.code === 'stray-file' && f.where.split('/').length === 2))
const own = check(lib, ref!, args.includes('--complete')).filter(f => !general.includes(f))
const elsewhere = lib.findings.filter(f => !own.includes(f) && !general.includes(f)).length
const all: Finding[] = [...general, ...own]
for (const x of all) console.log(`${x.level}  ${x.where}  ${x.text}`)
console.log(all.length ? `${all.filter(x => x.level === 'error').length} error(s), ${all.filter(x => x.level === 'warn').length} warning(s)` : 'no faults')
const kept = Object.entries(carried(lib, ref!))
if (kept.length) console.log(`carried for other apps, not read: ${kept.map(([o, n]) => `${o} ${n}`).join(', ')}`)
if (elsewhere) console.log(`(${elsewhere} fault(s) in other components; check them by name)`)
process.exit(all.some(x => x.level === 'error') ? 1 : 0)
