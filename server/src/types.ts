// Shared with web/src/types.ts. Mirrors the WebSocket protocol contract.
// TODO: extract to a shared package once we have more than one consumer.

export type Song = {
  title: string
  artist: string
  album: string
  durationSec: number
  positionSec: number
  // Encrypted NCM song id. Absent only for the idle placeholder.
  id?: string
}

// Music playback on the server's computer.
export type PlayerStatus = {
  playing: boolean
  volume: number // 0..1, before any ducking under the DJ voice
  // Set when something needs the listener's attention.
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

export type ServerEvent =
  | { type: 'hello'; sessionStartedAt: number; weather?: WeatherSnapshot }
  | { type: 'song'; song: Song }
  | { type: 'lyrics'; lyrics: Lyrics }
  | { type: 'song_progress'; positionSec: number; durationSec: number }
  | { type: 'player'; player: PlayerStatus }
  | { type: 'language'; language: Language }
  | { type: 'picks'; picks: Picks }
  | { type: 'tts_state'; state: 'speaking' | 'idle' }
  // True the moment a user_message lands; false once the reply turn
  // emits tts_state='speaking' (or fails). Lets the UI show a
  // "thinking" indicator instead of leaving the listener wondering.
  | { type: 'dj_thinking'; on: boolean }
  | { type: 'message_new'; message: Message }
  | { type: 'message_word'; id: string; wordIdx: number }
  | { type: 'message_done'; id: string }
  // Pushed on initial fetch + every periodic refresh, so long-lived
  // clients see weather change as the day moves.
  | { type: 'weather'; weather: WeatherSnapshot }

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
