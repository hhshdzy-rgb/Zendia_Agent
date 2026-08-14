// Shared with web/src/types.ts. Mirrors the WebSocket protocol contract.
// TODO: extract to a shared package once we have more than one consumer.

export type Song = {
  title: string
  artist: string
  album: string
  durationSec: number
  positionSec: number
  streamUrl?: string
  // Stable identity, for example an NCM song id. Used so a fresh signed URL
  // for the same track does not restart playback.
  id?: number
  // Album cover URL. Client feeds it to the OS media session so the track
  // shows real artwork on the lock screen / notification shade.
  artworkUrl?: string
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
  songId?: number
  wordTimings?: WordTiming[]
}

export type WeatherSnapshot = {
  text: string
  place: string
  tempC: number
  code: number  // WMO code; client maps to icon
}

export type ServerEvent =
  | { type: 'hello'; sessionStartedAt: number; weather?: WeatherSnapshot }
  | { type: 'song'; song: Song }
  | { type: 'song_progress'; positionSec: number }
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
  | { type: 'song_ended'; id?: number }
  | { type: 'skip_song'; id?: number }
  | { type: 'user_message'; text: string; clientMsgId: string }
  | { type: 'like_song'; songId: number; liked: boolean }
  | { type: 'dislike_song'; songId: number; title?: string; artist?: string }
  | { type: 'ping' }
