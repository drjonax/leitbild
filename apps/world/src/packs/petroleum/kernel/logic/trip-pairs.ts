// The two readings that guard one trip (op01-ce-s6b#votedPairs), and how they vote: either one trips; one without a signal, or
// beyond its range on the side that doesn't trip, casts no vote; with no reading left the trip acts. The time limit of 72 h
// on one reading, its override and the high trip that acts when both levels read below their range aren't built.
import { op01CeS6b } from '../../blocks/op01-ce-s6b.ts'

export interface TripPair { readonly pairId: string; readonly firstTag: string; readonly secondTag: string; readonly causeRefs: ReadonlyArray<string>; readonly deviationLimit_si: number; readonly deviationDelay_s: number; readonly bothBeyondRange: ReadonlyArray<{ readonly side: string; readonly action: string }> }
// spec: safety/cause-and-effect.md#the-pairs
export const tripPairs = (): ReadonlyArray<TripPair> => op01CeS6b.get('votedPairs') as unknown as ReadonlyArray<TripPair>
/** The pair of a cause. */
// spec: safety/cause-and-effect.md#the-pairs
export const tripPairOf = (causeId: string): TripPair | undefined => tripPairs().find(pair => pair.causeRefs.some(ref => ref.endsWith(`#causes[causeId=${causeId}]`)))

/** The reading beside a cause's own; `bothBeyondTrips`: whether the trip acts with both beyond their range on the other side. */
export interface OtherReading { readonly tag: string; readonly bothBeyondTrips: boolean }
// spec: safety/cause-and-effect.md#both-readings-beyond-the-range-on-the-side-that-does-not-trip
export const otherReadingOf = (causeId: string, tag: string, high: boolean): OtherReading | undefined => {
  const pair = tripPairOf(causeId)
  return pair && { tag: pair.firstTag === tag ? pair.secondTag : pair.firstTag, bothBeyondTrips: pair.bothBeyondRange.some(at => at.action === 'trip' && at.side === (high ? 'below' : 'above')) }
}
export type TripReading = 'trips' | 'good' | 'lost' | 'beyond'
// spec: safety/cause-and-effect.md#how-a-pair-acts
export const readingsTrip = (readings: ReadonlyArray<TripReading>, bothBeyondTrips = false): boolean => readings.includes('trips') || (!readings.includes('good') && (readings.includes('lost') || bothBeyondTrips))
/** One of the two is out: a reset waits for it. */
// spec: safety/cause-and-effect.md#how-a-pair-acts
export const oneOut = (readings: ReadonlyArray<TripReading>): boolean => readings.length === 2 && readings.filter(at => at === 'lost' || at === 'beyond').length === 1
