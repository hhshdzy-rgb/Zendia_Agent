import type { PlayerState } from '../types'

// Progress reports arrive every couple of seconds; in between, the position is
// estimated. The cap keeps it from running away if the reports stop.
const MAX_AHEAD_SEC = 3

/** Where the current song is at `now` (a performance.now() value). */
export function positionAt(
  state: Pick<PlayerState, 'song' | 'progressAt'>,
  now: number,
): number {
  const { positionSec, durationSec } = state.song
  if (state.progressAt === undefined) return positionSec
  const ahead = Math.min(MAX_AHEAD_SEC, Math.max(0, (now - state.progressAt) / 1000))
  const position = positionSec + ahead
  return durationSec > 0 ? Math.min(durationSec, position) : position
}
