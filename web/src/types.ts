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
}

export type ClientEvent =
  | { type: 'set_playing'; playing: boolean }
  | { type: 'set_volume'; volume: number }
  | { type: 'skip_song'; id?: string }
  | { type: 'replay'; id: string }
  | { type: 'user_message'; text: string; clientMsgId: string }
  | { type: 'like_song'; songId: string; liked: boolean }
  | { type: 'dislike_song'; songId: string; title?: string; artist?: string }
  | { type: 'ping' }

export type WeatherSnapshot = {
  text: string
  place: string
  tempC: number
  code: number  // WMO code; client maps to icon
}

export type PlayerState = {
  sessionStartedAt: number
  speaking: boolean
  // True between "user_message arrived" and "DJ reply audio starts".
  // Frontend uses it for a "thinking…" indicator while Claude generates.
  thinking: boolean
  song: Song
  lyrics?: Lyrics
  // When song.positionSec was last reported (performance.now()). Unset while
  // the position is not moving: paused, or not heard yet.
  progressAt?: number
  player: PlayerStatus
  messages: Message[]
  weather?: WeatherSnapshot
}
