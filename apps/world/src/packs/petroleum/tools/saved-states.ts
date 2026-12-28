// Saved states of an RC-14 run (owner, 28 Dec 2026), testing only: one file every `every_s` simulated seconds, and at the
// run's end the last completed scan and one from 10 to 20 s earlier, so that a repair can be tried from before a stop.
import { deserialize, serialize } from 'node:v8'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Rc14Saved, Rc14Testing } from '../kernel/case/rc14.ts'

/** Spacing of the states held in memory for the run's end, s. */
const behind_s = 10 // xbuild:literal tool: not a plant value

export const stateSaver = (folder: string, every_s: number): NonNullable<Rc14Testing['save']> => {
  if (!(every_s > 0)) throw new Error(`unsupported: a state every ${every_s} s`)
  mkdirSync(folder, { recursive: true })
  const write = (t_s: number, bytes: Uint8Array, name = '') => writeFileSync(join(folder, `state-${t_s.toFixed(1)}${name}.bin`), bytes)
  let latest: readonly [number, Uint8Array] | undefined, held: ReadonlyArray<readonly [number, Uint8Array]> = []
  const crossed = (t_s: number, period: number, scan_s: number) => Math.floor(t_s / period + 1e-9) > Math.floor((t_s - scan_s) / period + 1e-9)
  return {
    scan: (t_s, state) => {
      const scan_s = latest === undefined ? 0.1 : t_s - latest[0] // xbuild:literal tool: the first scan's length, only to place the files
      latest = [t_s, serialize(state)]
      if (crossed(t_s, every_s, scan_s)) write(...latest)
      if (crossed(t_s, behind_s, scan_s)) held = [latest, ...held.slice(0, 1)]
    },
    end: () => { for (const s of held.slice(1)) write(...s, '-before-end'); if (latest !== undefined) write(...latest, '-end') },
  }
}
export const readState = (path: string): Rc14Saved => deserialize(readFileSync(path)) as Rc14Saved
/** The runner's options: `--save-states <folder>` (`--save-every <s>`, 100 when absent), `--from-state <file>`, `--until <s>`. */
export const rc14Testing = (option: (name: string) => string | undefined): Rc14Testing | undefined => {
  const [folder, every, from, until] = ['save-states', 'save-every', 'from-state', 'until'].map(option)
  if (folder === undefined && from === undefined && until === undefined) return undefined
  return {
    ...(folder === undefined ? {} : { save: stateSaver(folder, Number(every ?? 100)) }), // xbuild:literal owner, 28 Dec 2026: a state every 100 simulated seconds
    ...(from === undefined ? {} : { from: readState(from) }), ...(until === undefined ? {} : { until_s: Number(until) }),
  }
}
