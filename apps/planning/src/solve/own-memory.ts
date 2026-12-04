// A solver child's own memory in use: the figure its ceiling (pool.ts CHILD_MEMORY_LIMIT_MB) is held against.
// Not RSS. On macOS RSS keeps counting the pages JavaScriptCore's allocator has already given back (marked
// reusable) until the kernel takes them, and a full collection does not lower it: measured on 4 Dec 2026, a
// flagship sub-solve read 128-147 MB of RSS at a physical footprint of 84-95 MB, so the guard stopped searches
// that used about 90 MB.
// - macOS: the process's physical footprint (proc_pid_rusage, RUSAGE_INFO_V2), what the kernel charges it.
// - Linux: its anonymous resident memory (RssAnon in /proc/self/status). The runtime's file pages are the same
//   files the service has mapped in the same unit, so what a child adds to the unit's memory is its own
//   anonymous memory; the allocator's returned pages leave it at once on Linux.
// Any other platform is refused when this module loads: there is no figure to hold the ceiling against.
import { readFileSync } from 'node:fs'
import { dlopen, FFIType, ptr } from 'bun:ffi'

/** RssAnon of a /proc/<pid>/status text, in bytes. */
export const rssAnonBytesOf = (status: string): number => {
  const match = /^RssAnon:\s+(\d+) kB$/m.exec(status)
  if (match === null) throw new Error('/proc/self/status has no RssAnon line')
  return Number(match[1]) * 1_024
}

const RUSAGE_INFO_V2 = 2
/**
 * rusage_info_v2 as 64-bit words (<libproc.h>): ri_uuid (words 0-1), user and system time, two wakeup counts,
 * pageins, wired size, resident size (word 8), then ri_phys_footprint.
 */
const PHYS_FOOTPRINT_WORD = 9

const darwinFootprint = (): (() => number) => {
  const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', { proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 } })
  // Room for rusage_info_v2 (the kernel writes its 20 words here), reused on every call.
  const info = new BigUint64Array(64)
  const at = ptr(info)
  return () => {
    if (symbols.proc_pid_rusage(process.pid, RUSAGE_INFO_V2, at) !== 0) throw new Error('proc_pid_rusage failed for this process')
    return Number(info[PHYS_FOOTPRINT_WORD])
  }
}

const linuxAnonymous = (): (() => number) => () => rssAnonBytesOf(readFileSync('/proc/self/status', 'utf8'))

const measure = (): (() => number) => {
  if (process.platform === 'darwin') return darwinFootprint()
  if (process.platform === 'linux') return linuxAnonymous()
  throw new Error(`Planning measures a solver's own memory on macOS and Linux only, not on ${process.platform}`)
}

/** This process's own memory in use, in bytes. */
export const ownMemoryBytes: () => number = measure()
