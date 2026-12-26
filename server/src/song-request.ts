// Finding the song a listener asked for by name. A singer they named comes
// first; with only a title, the original recording. Many recordings are not
// licensed to this API; then nothing is played and the listener is offered
// other songs to choose from.

import { searchCatalog, type CatalogSong, type NcmSong } from './ncm.js'

export type SongRequest = {
  title: string
  /** The singer the listener named; empty if they named none. */
  artist: string
  /** Who first released it, as far as the model knows; empty if unsure. */
  originalArtist: string
  live: boolean
}

/** A song the DJ chose itself, to be matched against what a search turns up. */
export type SongPick = {
  title: string
  /** Who performs the version meant; may hold several spellings of one name. */
  artists: string[]
}

export type Found = {
  song: NcmSong | null
  /** True when the version that was wanted cannot be played. */
  unavailable: boolean
  /** What to offer instead then: best first, at most three. */
  others: NcmSong[]
}

// NetEase's marks on a recording: 1 is an original, 2 a cover, 0 unknown.
const ORIGINAL = 1
const COVER = 2
const SEARCH_LIMIT = 20
const OFFERED = 3

// "晴天 (钢琴版) [原唱: 周杰伦]" is still 晴天.
export const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[(（[【].*?[)）\]】]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

export const plain =(text: string) => text.toLowerCase().replace(/\s/g, '')

const sungBy = (song: CatalogSong, artist: string) =>
  artist !== '' && song.artists.some((a) => plain(a).includes(plain(artist)))

const isLive = (song: CatalogSong) => /live|现场|演唱会/i.test(song.name)
const isInstrumental = (song: { name: string }) =>
  /钢琴|吉他版|弦乐|伴奏|纯音乐|八音盒|instrumental|piano|karaoke/i.test(song.name)
const isBackingTrack = (name: string) => /伴奏|karaoke|off[\s-]?vocal/i.test(name)

// Accents, width, punctuation and bracketed notes do not make another name.
const nameKey = (text: string) => {
  const unaccented = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
  return bare(unaccented) || plain(unaccented)
}

/**
 * The results that are the song the DJ meant: same title, and one of the named
 * performers. Best first; a backing track only if that was asked for.
 */
export function matchPick<T extends { name: string; artists: string[] }>(
  results: T[],
  pick: SongPick,
): T[] {
  const title = nameKey(pick.title)
  const singers = new Set(pick.artists.map(nameKey))
  const instrumental = isInstrumental({ name: pick.title })
  const otherKind = (song: T) => Number(isInstrumental(song) !== instrumental)
  return results
    .filter(
      (song) =>
        nameKey(song.name) === title &&
        song.artists.some((artist) => singers.has(nameKey(artist))) &&
        (!isBackingTrack(song.name) || isBackingTrack(pick.title)),
    )
    .sort((a, b) => otherKind(a) - otherKind(b))
}

// One entry for each singer, or name, so the three offered differ.
function distinct(songs: CatalogSong[], key: (song: CatalogSong) => string): CatalogSong[] {
  const seen = new Map<string, CatalogSong>()
  for (const song of songs) if (!seen.has(key(song))) seen.set(key(song), song)
  return [...seen.values()]
}

/**
 * Picks from search results; separate from searching so it can be tried alone.
 * `avoid` rules out offers only: the recording asked for is always played.
 */
export function chooseVersion(
  results: CatalogSong[],
  want: SongRequest,
  avoid: (song: CatalogSong) => boolean = () => false,
): Found {
  const playable = results.filter((s) => s.playable && bare(s.name) === bare(want.title))
  // Lower is better: the kind of recording asked for, sung, marked original.
  const rank = (s: CatalogSong) =>
    (isInstrumental(s) ? 4 : 0) +
    (isLive(s) !== want.live ? 2 : 0) +
    (s.originCoverType !== ORIGINAL ? 1 : 0)
  const ranked = (songs: CatalogSong[]) => [...songs].sort((a, b) => rank(a) - rank(b))

  const wanted = want.artist || want.originalArtist
  // With only a title there is nothing to go on but NetEase's own mark.
  const direct = ranked(wanted ? playable.filter((s) => sungBy(s, wanted)) : playable)[0]
  if (direct) return { song: direct, unavailable: false, others: [] }

  // Other recordings of it: the original singer's, then covers. Another singer's
  // "original" under the same title is a different song.
  const { originalArtist } = want
  const allowed = playable.filter((s) => !avoid(s))
  const theirs = ranked(allowed.filter((s) => sungBy(s, originalArtist)))
  const covers = ranked(
    originalArtist
      ? allowed.filter((s) => s.originCoverType === COVER || s.name.includes(originalArtist))
      : allowed,
  )
  const others = distinct([...theirs, ...covers], (s) => s.artists.join() || s.id)
  return { song: null, unavailable: true, others: others.slice(0, OFFERED) }
}

/** Throws when a search fails, which is not the same as finding nothing. */
export async function findRequested(
  want: SongRequest,
  avoid: (song: CatalogSong) => boolean = () => false,
): Promise<Found> {
  const queries = new Set(
    [want.artist, want.originalArtist, ''].map((who) => `${want.title} ${who}`.trim()),
  )
  const lists = await Promise.all([...queries].map((q) => searchCatalog(q, SEARCH_LIMIT)))
  const unique = new Map(lists.flat().map((s) => [s.id, s]))
  const found = chooseVersion([...unique.values()], want, avoid)

  // Short of other recordings: other songs by the same singer.
  const singer = want.artist || want.originalArtist
  if (found.unavailable && found.others.length < OFFERED && singer) {
    // A nicety: without it there are just fewer to choose from.
    const theirs = await searchCatalog(singer, SEARCH_LIMIT).catch(() => [])
    const more = theirs.filter(
      (s) =>
        s.playable &&
        sungBy(s, singer) &&
        bare(s.name) !== bare(want.title) &&
        !isInstrumental(s) &&
        !avoid(s),
    )
    found.others = [...found.others, ...distinct(more, (s) => bare(s.name))].slice(0, OFFERED)
  }
  return found
}
