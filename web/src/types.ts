export type Song = {
  title: string
  artist: string
  album: string
  durationSec: number
  positionSec: number
  id?: string
}

/** Music playback on the server's computer. */
export type PlayerStatus = {
  playing: boolean
  volume: number
  error?: string
}

export type LyricLine = {
  /** Seconds from the start of the song. */
  t: number
  text: string
  /** Chinese translation, for songs in other languages. */
  tr?: string
}

export type Lyrics = {
  songId: string
  status: 'ok' | 'pure' | 'none'
  lines: LyricLine[]
}

export type WordTiming = {
  word: string
  start: number
  end: number
}

/** A song that started, shown as a cover card with the DJ's first line on it. */
export type TrackCard = {
  title: string
  artist: string
  album: string
  coverUrl?: string
}

export type Message = {
  id: string
  ts: number
  type: 'dj_say' | 'song' | 'system' | 'user_chat'
  text: string
  status: 'pending' | 'speaking' | 'done' | 'failed'
  highlightWord?: number
  audioUrl?: string
  songId?: string
  wordTimings?: WordTiming[]
  // Not stored in the database; lives as long as the server does.
  track?: TrackCard
}

export type ClientEvent =
  | { type: 'set_playing'; playing: boolean }
  | { type: 'set_volume'; volume: number }
  | { type: 'skip_song'; id?: string }
  | { type: 'replay'; id: string }
  | { type: 'user_message'; text: string; clientMsgId: string }
  | { type: 'like_song'; songId: string; liked: boolean }
  | { type: 'dislike_song'; songId: string; title?: string; artist?: string }
  | { type: 'set_language'; language: Language }
  | { type: 'play_pick'; id: string }
  | { type: 'ping' }

/** The songs offered to start with, before anything has played. */
export type Picks = {
  status: 'loading' | 'ready' | 'none'
  songs: (TrackCard & { id: string })[]
}

/** The language the DJ speaks. */
export type Language = 'zh' | 'en'

export type WeatherSnapshot = {
  text: string
  place: string
  tempC: number
  code: number  // WMO code; client maps to icon
}

export type PlayerState = {
  sessionStartedAt: number
  speaking: boolean
  language: Language
  // True between "user_message arrived" and "DJ reply audio starts".
  // Frontend uses it for a "thinking…" indicator while Claude generates.
  thinking: boolean
  song: Song
  lyrics?: Lyrics
  picks?: Picks
  // When song.positionSec was last reported (performance.now()). Unset while
  // the position is not moving: paused, or not heard yet.
  progressAt?: number
  player: PlayerStatus
  messages: Message[]
  weather?: WeatherSnapshot
}
