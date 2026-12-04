import { describe, expect, test } from 'bun:test'
import { ownMemoryBytes, rssAnonBytesOf } from './own-memory.ts'

describe('a solver\'s own memory in use (the figure its ceiling holds against)', () => {
  test('rises by what the process fills', () => {
    const before = ownMemoryBytes()
    const filled = new Uint8Array(64 * 1_048_576).fill(1)
    expect(ownMemoryBytes() - before).toBeGreaterThan(56 * 1_048_576)
    expect(filled[filled.length - 1]).toBe(1)
  })

  test('on Linux it is RssAnon of /proc/self/status, and a status without it is refused', () => {
    const status = 'Name:\tbun\nVmRSS:\t  151236 kB\nRssAnon:\t   91324 kB\nRssFile:\t   59912 kB\nRssShmem:\t       0 kB\n'
    expect(rssAnonBytesOf(status)).toBe(91_324 * 1_024)
    expect(() => rssAnonBytesOf('Name:\tbun\nVmRSS:\t  151236 kB\n')).toThrow('no RssAnon')
  })
})
