import { describe, expect, test } from 'bun:test'
import { createMapPerformanceDiagnostics, startFrameLagMonitor } from '../src/ui/map-runtime/map-performance-diagnostics.ts'

const labels = (diagnostics: ReturnType<typeof createMapPerformanceDiagnostics>): ReadonlyArray<string> =>
  diagnostics.snapshot().summaryDetails.map(detail => detail.label)

describe('map frame-lag monitor', () => {
  test('without a running monitor the diagnostics report no frame lag, not a lag of zero', () => {
    const diagnostics = createMapPerformanceDiagnostics(() => 0)
    expect(diagnostics.snapshot().frameLag).toBeNull()
    expect(labels(diagnostics)).not.toContain('Frame lag events')
  })

  test('a running monitor asks for frames and reports lag; stopped, it asks for none and reports none', () => {
    const diagnostics = createMapPerformanceDiagnostics(() => 0)
    let pending: FrameRequestCallback | null = null
    let cancelled = 0
    const stop = startFrameLagMonitor(diagnostics, {
      now: () => 0,
      requestFrame: callback => { pending = callback; return 1 },
      cancelFrame: () => { cancelled += 1; pending = null },
    })
    const frame = pending as FrameRequestCallback | null
    if (!frame) throw new Error('expected a requested frame')
    frame(100)
    expect(diagnostics.snapshot().frameLag?.sampleCount).toBe(1)
    expect(labels(diagnostics)).toContain('Frame lag events')
    stop()
    expect(cancelled).toBe(1)
    expect(pending).toBeNull()
    expect(diagnostics.snapshot().frameLag).toBeNull()
  })
})
