import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WebSocket } from 'ws'
import { dislikedRepo, messagesRepo, playsRepo, settingsRepo } from './db.js'
import { isSongId, setSongLiked } from './ncm.js'
import type {
  ClientEvent,
  Language,
  Lyrics,
  Message,
  Picks,
  PlayerStatus,
  ServerEvent,
  Song,
  WeatherSnapshot,
} from './types.js'

// Playback requests from the web page, carried out by the DJ loop.
export type Control = Extract<
  ClientEvent,
  {
    type:
      | 'set_playing'
      | 'set_volume'
      | 'replay'
      | 'set_language'
      | 'play_pick'
      | 'a2ui_action'
  }
>

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(__dirname, '..')
const LEARNED_LIKES_PATH = path.join(SERVER_ROOT, 'user', 'learned-likes.md')
const DISLIKED_PATH = path.join(SERVER_ROOT, 'user', 'disliked.md')

// Single shared broadcaster. State is the union of the most recent
// snapshot-worthy events: song, speaking state, and recent messages.
// New clients receive the snapshot before live events.

const HISTORY_LIMIT = 20

export class Hub {
  readonly sessionStartedAt = Date.now()
  private song: Song | null = null
  private lyrics: Lyrics | null = null
  private picks: Picks | null = null
  private speaking = false
  private language: Language = settingsRepo.get('language') === 'en' ? 'en' : 'zh'
  private player: PlayerStatus = { playing: false, volume: 1 }
  private messages: Message[] = []
  private clients = new Set<WebSocket>()
  // Why the current song should hand off: it finished, or was skipped.
  private handoffReason: 'ended' | 'skip' | null = null
  private thinking = false
  private weather: WeatherSnapshot | null = null
  private nextSong: { title: string | null } | null = null
  private songEndedListeners = new Set<() => void>()
  private userMessageListeners = new Set<(text: string) => void>()
  private controlListeners = new Set<(control: Control) => void>()
  private listenerJoinedListeners = new Set<() => void>()
  // Trim absurdly long inputs so a single user can't blow up token budget
  // or the prompt size in one go.
  private static readonly MAX_USER_MESSAGE_CHARS = 1000

  getLanguage(): Language {
    return this.language
  }

  findMessage(id: string): Message | undefined {
    return this.messages.find((m) => m.id === id)
  }

  getHandoffReason(): 'ended' | 'skip' | null {
    return this.handoffReason
  }

  onSongEnded(fn: () => void): () => void {
    this.songEndedListeners.add(fn)
    return () => {
      this.songEndedListeners.delete(fn)
    }
  }

  onControl(fn: (control: Control) => void): () => void {
    this.controlListeners.add(fn)
    return () => {
      this.controlListeners.delete(fn)
    }
  }

  // Someone opened the page.
  onListenerJoined(fn: () => void): () => void {
    this.listenerJoinedListeners.add(fn)
    return () => {
      this.listenerJoinedListeners.delete(fn)
    }
  }

  // The current song is over (finished, or the listener wants another).
  requestHandoff(reason: 'ended' | 'skip'): void {
    this.handoffReason = reason
    this.songEndedListeners.forEach((fn) => fn())
  }

  // Subscribers (live loop, mainly) get notified after the user message
  // has been persisted + broadcast, so they can react with a Claude turn.
  onUserMessage(fn: (text: string) => void): () => void {
    this.userMessageListeners.add(fn)
    return () => {
      this.userMessageListeners.delete(fn)
    }
  }

  handleClientEvent(event: ClientEvent): void {
    switch (event.type) {
      case 'set_playing':
      case 'replay':
      case 'play_pick':
        this.controlListeners.forEach((fn) => fn(event))
        return
      case 'a2ui_action':
        if (typeof event.action?.name !== 'string') return
        this.controlListeners.forEach((fn) => fn(event))
        return
      case 'set_volume':
        if (!Number.isFinite(event.volume)) return
        this.controlListeners.forEach((fn) => fn(event))
        return
      case 'set_language':
        if (event.language !== 'zh' && event.language !== 'en') return
        if (event.language === this.language) return
        settingsRepo.set('language', event.language)
        this.emit({ type: 'language', language: event.language })
        this.controlListeners.forEach((fn) => fn(event))
        return
      case 'skip_song':
        // Match against current song id when the client provides one; this
        // guards against stale events after the server has already swapped.
        if (event.id !== undefined && event.id !== this.song?.id) return
        this.requestHandoff('skip')
        return
      case 'user_message': {
        const text = event.text?.trim()
        const id = event.clientMsgId?.trim()
        if (!text || !id) return // silent drop on malformed frames
        const truncated =
          text.length > Hub.MAX_USER_MESSAGE_CHARS
            ? text.slice(0, Hub.MAX_USER_MESSAGE_CHARS)
            : text
        const message: Message = {
          id,
          ts: Math.floor((Date.now() - this.sessionStartedAt) / 1000),
          type: 'user_chat',
          text: truncated,
          status: 'done',
        }
        // Reuse the message_new path so the broadcast + dedup + DB insert
        // logic stays in one place.
        this.emit({ type: 'message_new', message })
        // Light up the "thinking…" indicator immediately. The reply turn
        // will clear it when it emits tts_state='speaking' (or fails).
        this.emit({ type: 'dj_thinking', on: true })
        this.userMessageListeners.forEach((fn) => fn(truncated))
        return
      }
      case 'like_song': {
        const { songId, liked } = event
        if (!isSongId(songId)) return
        // Fire-and-forget: write the local "learned" record first (cheap,
        // synchronous) so model context catches it next turn even if the
        // NCM API is slow / fails. Then call NCM.
        if (liked && this.song?.id === songId) {
          this.appendLearnedLike(this.song.title, this.song.artist)
        }
        playsRepo.setLiked(songId, liked)
        setSongLiked(songId, liked)
          .then(() => console.log(`[hub] NCM like(${songId}, ${liked}) ok`))
          .catch((err) => {
            console.warn(`[hub] NCM like threw:`, (err as Error).message)
          })
        return
      }
      case 'dislike_song': {
        const { songId, title, artist } = event
        if (!isSongId(songId)) return
        // The database is what keeps the DJ from picking it again; the line in
        // the user corpus only tells the model. Resolve title/artist from
        // current song if the client didn't include them.
        const fallbackTitle = this.song?.id === songId ? this.song.title : 'unknown'
        const fallbackArtist = this.song?.id === songId ? this.song.artist : 'unknown'
        const disliked = {
          songId,
          title: (title?.trim() || fallbackTitle) ?? 'unknown',
          artist: (artist?.trim() || fallbackArtist) ?? 'unknown',
        }
        // Must be stored before the skip below chooses the next song.
        try {
          dislikedRepo.add(disliked)
        } catch (err) {
          console.warn('[hub] failed to store disliked:', (err as Error).message)
        }
        this.appendDislike(songId, disliked.title, disliked.artist)
        // Trigger a fast skip if it's the currently-playing track. Same
        // path the Skip button uses, so the live loop does the right thing
        // (skipToNext → introduceNext).
        if (this.song?.id === songId) this.requestHandoff('skip')
        return
      }
      case 'ping':
        return
    }
  }

  private appendDislike(songId: string, title: string, artist: string): void {
    try {
      const dir = path.dirname(DISLIKED_PATH)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().slice(0, 10)
      const line = `- ${stamp}: ${title} — ${artist} (id ${songId})\n`
      if (!existsSync(DISLIKED_PATH)) {
        appendFileSync(
          DISLIKED_PATH,
          `# Disliked songs\n\nThe listener pressed "not for me" on these. **Do not recommend any track from this list — find something different.**\n\n`,
        )
      }
      appendFileSync(DISLIKED_PATH, line)
      console.log(`[hub] dislike persisted: ${title} — ${artist}`)
    } catch (err) {
      console.warn('[hub] failed to append disliked:', (err as Error).message)
    }
  }

  private appendLearnedLike(title: string, artist: string): void {
    try {
      const dir = path.dirname(LEARNED_LIKES_PATH)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().slice(0, 10)
      const line = `- ${stamp}: ${title} — ${artist}\n`
      if (!existsSync(LEARNED_LIKES_PATH)) {
        appendFileSync(
          LEARNED_LIKES_PATH,
          `# Learned likes\n\nSongs the listener heart-ed in-app. Treat as strong signal for recommendations.\n\n`,
        )
      }
      appendFileSync(LEARNED_LIKES_PATH, line)
    } catch (err) {
      console.warn('[hub] failed to append learned-like:', (err as Error).message)
    }
  }

  emit(event: ServerEvent): void {
    this.apply(event)
    const frame = JSON.stringify(event)
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) ws.send(frame)
    }
  }

  snapshot(): {
    sessionStartedAt: number
    song: Song | null
    player: PlayerStatus
    speaking: boolean
    messages: Message[]
  } {
    return {
      sessionStartedAt: this.sessionStartedAt,
      song: this.song,
      player: this.player,
      speaking: this.speaking,
      messages: this.messages,
    }
  }

  subscribe(ws: WebSocket): void {
    this.clients.add(ws)
    this.sendSnapshot(ws)
    ws.on('close', () => this.clients.delete(ws))
    ws.on('error', () => this.clients.delete(ws))
    this.listenerJoinedListeners.forEach((fn) => fn())
  }

  setNextSong(next: { title: string | null } | null): void {
    this.nextSong = next
    this.emit({ type: 'next_song', next })
  }

  // Undefined takes the line away: nothing is known about where they are now.
  setWeather(snapshot: WeatherSnapshot | undefined): void {
    this.weather = snapshot ?? null
    this.emit({ type: 'weather', weather: snapshot })
  }

  private sendSnapshot(ws: WebSocket): void {
    const send = (e: ServerEvent) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(e))
    }
    send({
      type: 'hello',
      sessionStartedAt: this.sessionStartedAt,
      ...(this.weather ? { weather: this.weather } : {}),
    })
    if (this.song) send({ type: 'song', song: this.song })
    if (this.lyrics) send({ type: 'lyrics', lyrics: this.lyrics })
    send({ type: 'player', player: this.player })
    send({ type: 'language', language: this.language })
    if (this.picks) send({ type: 'picks', picks: this.picks })
    // Always sent: a page that was open before a restart drops what it had.
    send({ type: 'next_song', next: this.nextSong })
    for (const message of this.messages) {
      send({ type: 'message_new', message })
    }
    send({ type: 'tts_state', state: this.speaking ? 'speaking' : 'idle' })
    if (this.thinking) send({ type: 'dj_thinking', on: true })
  }

  private apply(event: ServerEvent): void {
    switch (event.type) {
      case 'song':
        this.song = event.song
        this.handoffReason = null
        // A real song is on: what was offered to start with is over.
        if (event.song.id) this.picks = null
        if (this.lyrics?.songId !== event.song.id) this.lyrics = null
        return
      case 'lyrics':
        this.lyrics = event.lyrics
        return
      case 'song_progress':
        if (this.song) {
          const { positionSec, durationSec } = event
          this.song = { ...this.song, positionSec, durationSec }
        }
        return
      case 'player':
        this.player = event.player
        return
      case 'language':
        this.language = event.language
        return
      case 'picks':
        this.picks = event.picks
        return
      case 'tts_state':
        this.speaking = event.state === 'speaking'
        // Once the DJ actually starts speaking, the thinking spinner
        // should drop. Same for explicit idle (failed reply, etc.).
        if (this.thinking) this.thinking = false
        return
      case 'dj_thinking':
        this.thinking = event.on
        return
      case 'message_new': {
        if (this.messages.some((m) => m.id === event.message.id)) return
        this.messages.push(event.message)
        if (this.messages.length > HISTORY_LIMIT) {
          this.messages.splice(0, this.messages.length - HISTORY_LIMIT)
        }
        // A card on its own carries no words; keep it out of the history the
        // model reads. The song itself is recorded where it is started.
        if (event.message.text) messagesRepo.insert(event.message)
        return
      }
      case 'message_word': {
        const idx = this.messages.findIndex((m) => m.id === event.id)
        if (idx >= 0) {
          this.messages[idx] = { ...this.messages[idx]!, highlightWord: event.wordIdx }
          messagesRepo.updateWord(event.id, event.wordIdx)
        }
        return
      }
      case 'message_done': {
        const idx = this.messages.findIndex((m) => m.id === event.id)
        if (idx >= 0) {
          this.messages[idx] = { ...this.messages[idx]!, status: 'done', highlightWord: undefined }
          messagesRepo.markDone(event.id)
        }
        return
      }
      case 'message_a2ui': {
        const idx = this.messages.findIndex((m) => m.id === event.id)
        if (idx >= 0) {
          const message = this.messages[idx]!
          this.messages[idx] = { ...message, a2ui: [...(message.a2ui ?? []), ...event.messages] }
        }
        return
      }
      case 'hello':
        return
      case 'weather':
        this.weather = event.weather ?? null
        return
    }
  }
}
