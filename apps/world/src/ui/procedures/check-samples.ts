// The procedure window samples the check on screen this often while it is in sight (ProcedureSystemModal.svelte).
export const CHECK_SAMPLE_MS = 250

/** Samples the check every CHECK_SAMPLE_MS from now; the returned function stops it. */
export const sampleCheck = (sample: () => void): (() => void) => {
  const samples = window.setInterval(sample, CHECK_SAMPLE_MS)
  return () => { window.clearInterval(samples) }
}
