// What the listener did with the songs played before, and in what weather and at
// what hour. Nothing here says which songs suit rain or a late night: that is
// read off these records.

import { isDisliked } from './blocklist.js'
import { playsRepo, type Play } from './db.js'
import type { NcmSong } from './ncm.js'

export type Slot = 'morning' | 'afternoon' | 'evening' | 'night'
export type Sky = 'clear' | 'cloudy' | 'rain' | 'snow'
export type Conditions = { slot: Slot; sky: Sky | null }

// A skip this early says the song was not wanted; a later one says nothing.
const EARLY_SKIP_SEC = 30
// Fewer judged songs than this in one kind of conditions, and they are widened.
const ENOUGH = 5
const MAX_LIKED = 20
const MAX_UNWANTED = 10

export function slotOf(date: Date): Slot {
  const h = date.getHours()
  if (h >= 5 && h < 11) return 'morning'
  if (h >= 11 && h < 17) return 'afternoon'
  if (h >= 17 && h < 22) return 'evening'
  return 'night'
}

/** `code` is a WMO weather code. */
export function skyOf(code: number): Sky {
  if (code <= 1) return 'clear'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if (code >= 51) return 'rain'
  return 'cloudy'
}

export function conditionsNow(weather: { code: number } | undefined, now = new Date()): Conditions {
  return { slot: slotOf(now), sky: weather ? skyOf(weather.code) : null }
}

export type Verdict = 'liked' | 'unwanted'

/** Null when what happened says nothing either way. */
export function verdictOf(play: Play): Verdict | null {
  if (play.liked) return 'liked'
  if (play.outcome === 'error') return null
  if (play.outcome === 'skipped' && (play.listenedSec ?? 0) < EARLY_SKIP_SEC) return 'unwanted'
  if (play.outcome === 'finished') return 'liked'
  // They named it or chose it themselves.
  return play.source === 'asked' || play.source === 'picked' ? 'liked' : null
}

type Judged = { play: Play; verdict: Verdict }

// One entry a song, newest first, going by the latest time it said something.
function judge(plays: Play[]): Judged[] {
  const seen = new Map<string, Judged>()
  for (const play of plays) {
    if (seen.has(play.songId)) continue
    const verdict = verdictOf(play)
    if (verdict) seen.set(play.songId, { play, verdict })
  }
  return [...seen.values()]
}

// "Not for me" is dealt with elsewhere and must not show up as liked here.
const allowed = ({ play }: Judged) =>
  !isDisliked({ id: play.songId, name: play.title, artists: play.artists })

// The same hour and sky, then the same hour, then everything.
function levels(now: Conditions): Array<{ where: string; judged: Judged[] }> {
  const plays = playsRepo.all()
  const inSlot = plays.filter((p) => p.slot === now.slot)
  const sets = [
    { where: `in the ${now.slot}`, plays: inSlot },
    { where: 'at any time', plays },
  ]
  if (now.sky) {
    sets.unshift({
      where: `in the ${now.slot} under a ${now.sky} sky`,
      plays: inSlot.filter((p) => p.sky === now.sky),
    })
  }
  return sets.map((s) => ({ where: s.where, judged: judge(s.plays).filter(allowed) }))
}

// The narrowest level with enough to go on; the widest if none has.
function firstWithEnough(all: ReturnType<typeof levels>): number {
  const index = all.findIndex((l) => l.judged.length >= ENOUGH)
  return index < 0 ? all.length - 1 : index
}

const name = ({ play }: Judged) => `${play.title} - ${play.artists.join(' / ')}`

/** A section for the system prompt; empty while there is nothing to tell. */
export function historyNote(weather: { code: number } | undefined): string {
  const all = levels(conditionsNow(weather))
  const { where, judged } = all[firstWithEnough(all)]!
  if (judged.length === 0) return ''
  const list = (verdict: Verdict, max: number) =>
    judged
      .filter((j) => j.verdict === verdict)
      .slice(0, max)
      .map((j) => `- ${name(j)}`)
  const liked = list('liked', MAX_LIKED)
  const unwanted = list('unwanted', MAX_UNWANTED)
  const lines = [`# What the listener did with songs played ${where}`]
  if (liked.length > 0) lines.push('', 'Heard through, asked for or hearted:', ...liked)
  if (unwanted.length > 0) lines.push('', 'Skipped within seconds:', ...unwanted)
  lines.push(
    '',
    'Go by this for what kind of song suits this moment. They know these already: when choosing, suggest other songs in the same spirit.',
  )
  return `\n\n---\n\n${lines.join('\n')}`
}

/**
 * A song they liked before, to play again: from conditions like these if there
 * is one that is not in `exclude`, otherwise from wider ones.
 */
export function recallSong(
  weather: { code: number } | undefined,
  exclude: ReadonlySet<string>,
): NcmSong | null {
  const all = levels(conditionsNow(weather))
  for (const { judged } of all.slice(firstWithEnough(all))) {
    const songs = judged.filter((j) => j.verdict === 'liked' && !exclude.has(j.play.songId))
    const chosen = songs[Math.floor(Math.random() * songs.length)]
    if (!chosen) continue
    const { play } = chosen
    return {
      id: play.songId,
      originalId: play.originalId,
      name: play.title,
      artists: play.artists,
      album: play.album,
      durationSec: play.durationSec,
      ...(play.coverUrl && { coverUrl: play.coverUrl }),
    }
  }
  return null
}
