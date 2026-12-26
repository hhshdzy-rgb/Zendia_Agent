// Songs the listener marked "not for me". The DJ never picks one again, though
// they can still be asked for by name.

import { dislikedRepo, type Disliked } from './db.js'
import { bare, plain } from './song-request.js'

type Candidate = { id: string; name: string; artists: string[] }

// A title that is all brackets or punctuation has no bare form to go by.
const titleKey = (title: string) => bare(title) || plain(title)

/** The same recording, or a song of the same name by one of the same singers. */
export function matches(song: Candidate, disliked: Disliked): boolean {
  if (song.id === disliked.songId) return true
  if (titleKey(song.name) !== titleKey(disliked.title)) return false
  // Singers are stored as "A, B", and a name may itself hold a comma.
  const singers = `,${plain(disliked.artist)},`
  return song.artists.some((artist) => singers.includes(`,${plain(artist)},`))
}

export function isDisliked(song: Candidate): boolean {
  return dislikedRepo.all().some((disliked) => matches(song, disliked))
}
