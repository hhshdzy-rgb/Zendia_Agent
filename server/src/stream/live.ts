import { runLlm } from '../llm.js'
import { buildContext } from '../context.js'
import { buildDjDirective, parseDjReply, type DjReply } from '../dj-contract.js'
import type { Control, Hub } from '../hub.js'
import { getLyrics, NcmError, searchSong, type NcmSong } from '../ncm.js'
import { Player } from '../player.js'
import { cachedClipPath, synthesize, type SynthResult } from '../tts.js'
import type { Song } from '../types.js'
import { playVoice, type VoiceClip } from '../voice.js'
import { getWeather } from '../weather.js'
import { messagesRepo } from '../db.js'

// Live DJ runtime:
// 1. build context + directive
// 2. call Claude and parse { say, play, reason, segue }
// 3. resolve the next song and synthesize DJ voice
// 4. play both on this computer and mirror song/message events over the hub
//
// Important handoff rule: when a song has ended and Claude selects the next
// track, start it as soon as the intro segment begins. The DJ voice then
// rides over the new track's intro instead of leaving a long silence.

const PER_WORD_MS = 240
const PAUSE_BETWEEN_MS = Number(process.env.ZENDIA_DJ_PAUSE_MS ?? 180_000)
const MIN_TURN_MS = Number(process.env.ZENDIA_DJ_MIN_TURN_MS ?? 8000)
// Wait before trying again when a turn ends with nothing to play.
const RETRY_MS = 30_000
const MAX_PLAYBACK_FAILURES = 3
const CLAUDE_TIMEOUT_MS = 30_000
const FAST_SKIP_QUERIES = (
  process.env.ZENDIA_FAST_SKIP_QUERIES ?? 'Jay Chou Qing Tian|Eason Chan Ten Years|Bread If'
)
  .split('|')
  .map((q) => q.trim())
  .filter(Boolean)

// Shown until the listener presses play and the first pick starts.
const FALLBACK_SONG: Song = {
  title: 'Start',
  artist: 'Zendia',
  album: 'Demo',
  durationSec: 0,
  positionSec: 0,
}

async function synthesizeSafely(text: string): Promise<SynthResult | null> {
  try {
    return await synthesize(text)
  } catch (err) {
    console.warn('[live] tts failed:', (err as Error).message)
    return null
  }
}

/** First playable hit across the queries. Throws only for errors that will not fix themselves. */
async function resolvePlayQueue(
  queries: string[],
  excludeId: string | undefined,
): Promise<NcmSong | null> {
  for (const query of queries) {
    if (!query.trim()) continue
    let hits
    try {
      hits = await searchSong(query, 5)
    } catch (err) {
      if (err instanceof NcmError && err.fatal) throw err
      console.warn(`[live] ncm search threw for "${query}":`, (err as Error).message)
      continue
    }
    const hit = hits.find((h) => h.id !== excludeId)
    if (hit) return hit
  }
  return null
}

export function startLiveDJ(hub: Hub): () => Promise<void> {
  let stopped = false
  // Whether the listener wants the station on. Nothing plays until they ask.
  let wanting = false
  let errorMessage: string | undefined
  let playbackFailures = 0
  let lastSongId: string | undefined
  let currentSong: { title: string; artist: string } | null = null
  let turnInFlight = false
  let runImmediatelyAfterTurn = false
  let fastSkipInFlight = false
  let fastSkipCursor = 0
  // Latest unanswered user chat. Set by onUserMessage; consumed by the next
  // generateTurn (and immediately cleared so we don't keep replying to it).
  // Multiple messages arriving while a turn is in flight collapse to the
  // most recent — earlier ones still appear in the timeline but only the
  // last gets a dedicated DJ reply.
  let pendingUserMessage: string | null = null
  // Ends the line being spoken right now (live or replayed), if any.
  let endSpeech: (() => void) | null = null
  let nextTurnTimer: ReturnType<typeof setTimeout> | null = null

  const publishPlayer = () => {
    hub.emit({
      type: 'player',
      player: {
        playing: wanting,
        volume: player.volume,
        ...(errorMessage && { error: errorMessage }),
      },
    })
  }

  const clearNextTurn = () => {
    if (nextTurnTimer) clearTimeout(nextTurnTimer)
    nextTurnTimer = null
  }

  const scheduleNextTurn = (delayMs: number) => {
    clearNextTurn()
    nextTurnTimer = setTimeout(() => {
      nextTurnTimer = null
      if (!stopped) void generateTurn()
    }, delayMs)
  }

  // Stop broadcasting until the listener presses play again.
  const halt = (message: string) => {
    console.warn(`[live] halted: ${message}`)
    errorMessage = message
    wanting = false
    clearNextTurn()
    publishPlayer()
  }

  const player = new Player({
    onProgress: (positionSec, durationSec) => {
      playbackFailures = 0
      if (errorMessage) {
        errorMessage = undefined
        publishPlayer()
      }
      hub.emit({ type: 'song_progress', positionSec, durationSec })
    },
    onChange: () => {
      // A loaded track that is not playing means it was paused.
      if (player.hasTrack && !player.playing) wanting = false
      publishPlayer()
    },
    onEnded: () => hub.requestHandoff('ended'),
    onError: (error) => {
      playbackFailures++
      if (error.fatal || playbackFailures >= MAX_PLAYBACK_FAILURES) {
        halt(error.message)
        return
      }
      console.warn(`[live] playback error: ${error.message}`)
      errorMessage = error.message
      publishPlayer()
      if (wanting && !turnInFlight) scheduleNextTurn(RETRY_MS)
    },
  })

  // Called when a spoken line finishes. An unanswered listener message gets
  // its reply turn right away, whether or not this turn changed songs.
  const replyIfPending = (): boolean => {
    if (pendingUserMessage === null) return false
    // Ending the line cleared the "thinking…" indicator; put it back.
    hub.emit({ type: 'dj_thinking', on: true })
    scheduleNextTurn(0)
    return true
  }

  // Release the turn and decide when the next one runs.
  const finishTurn = (turnStart: number) => {
    turnInFlight = false
    const songEndedMeanwhile = runImmediatelyAfterTurn
    runImmediatelyAfterTurn = false
    if (replyIfPending()) return
    if (!wanting) return
    if (!player.hasTrack) {
      scheduleNextTurn(songEndedMeanwhile ? 0 : RETRY_MS)
      return
    }
    scheduleNextTurn(Math.max(PAUSE_BETWEEN_MS, MIN_TURN_MS - (Date.now() - turnStart)))
  }

  const unsubscribeSongEnded = hub.onSongEnded(() => {
    if (hub.getHandoffReason() === 'skip') {
      void fastSkipNow()
      return
    }
    if (turnInFlight) {
      runImmediatelyAfterTurn = true
      console.log('[live] song ended while turn is in flight; queued next turn')
      return
    }
    if (wanting) scheduleNextTurn(0)
  })

  const unsubscribeUserMessage = hub.onUserMessage((text) => {
    pendingUserMessage = text
    console.log(`[live] user message: ${JSON.stringify(text.slice(0, 60))}`)
    // Cut the current line so the reply is not kept waiting.
    endSpeech?.()
    if (!turnInFlight) scheduleNextTurn(0)
  })

  const unsubscribeControl = hub.onControl((control) => handleControl(control))

  function handleControl(control: Control) {
    switch (control.type) {
      case 'set_volume':
        void player.setVolume(control.volume)
        return
      case 'replay': {
        const message = hub.findMessage(control.id)
        const file = message?.audioUrl ? cachedClipPath(message.audioUrl) : null
        if (file) replayClip(file)
        return
      }
      case 'set_playing': {
        if (!control.playing) {
          wanting = false
          clearNextTurn()
          endSpeech?.()
          void player.pause()
          publishPlayer()
          return
        }
        if (wanting) return
        wanting = true
        errorMessage = undefined
        playbackFailures = 0
        publishPlayer()
        if (player.hasTrack) {
          void player.resume()
          if (!turnInFlight) scheduleNextTurn(PAUSE_BETWEEN_MS)
        } else if (!turnInFlight) {
          scheduleNextTurn(0)
        }
        return
      }
    }
  }

  const generateTurn = async () => {
    if (stopped || turnInFlight) return
    if (!wanting && pendingUserMessage === null) return
    turnInFlight = true
    const turnStart = Date.now()

    // Consume any pending user message — if present, this turn becomes
    // a direct reply (mode = 'reply') instead of a normal broadcast turn.
    const userMessage = pendingUserMessage
    pendingUserMessage = null

    const handoffReason = hub.getHandoffReason()
    const mode: 'intro' | 'mid-song' | 'reply' = userMessage
      ? 'reply'
      : player.hasTrack
        ? 'mid-song'
        : 'intro'

    // Weather goes into context every turn so the model can use it as a
    // silent signal for song selection (per user/mood-rules.md). The
    // persona governs whether it's spoken aloud — only on the first
    // intro of the session, otherwise it shapes picks invisibly.
    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
    })
    const recentlyPlayed = messagesRepo.recentSongs(20).map((s) => s.text)
    const directive = buildDjDirective({
      ...(currentSong ? { nowPlaying: currentSong } : {}),
      mode,
      ...(userMessage ? { userMessage } : {}),
      ...(recentlyPlayed.length > 0 ? { recentlyPlayed } : {}),
    })
    const userInput = userMessage
      ? `The listener just said: "${userMessage}"`
      : handoffReason === 'skip'
        ? 'The listener just skipped the current song. Pick a different new track now; do not keep commenting on the skipped track.'
        : undefined

    let reply: DjReply | null = null
    try {
      const result = await runLlm(directive, {
        systemPrompt: userInput
          ? `${ctx.systemPrompt}\n\n---\n\n# User input\n\n${userInput}`
          : ctx.systemPrompt,
        timeoutMs: CLAUDE_TIMEOUT_MS,
      })
      if (!result.ok) {
        console.warn(`[live] claude failed in ${result.durationMs}ms:`, result.error?.slice(0, 200))
      } else {
        reply = parseDjReply(result.text ?? '')
        if (!reply) {
          console.warn('[live] reply did not match contract:', result.text?.slice(0, 200))
        } else {
          console.log(
            `[live] turn ok in ${result.durationMs}ms, ${reply.say.length} chars, play=${JSON.stringify(reply.play)}`,
          )
        }
      }
    } catch (err) {
      console.warn('[live] generation threw:', (err as Error).message)
    }

    if (stopped) return
    if (!reply) {
      turnInFlight = false
      // If this was a reply turn (user message in flight), drop the
      // "thinking…" indicator so the UI doesn't hang on it.
      if (mode === 'reply') hub.emit({ type: 'dj_thinking', on: false })
      if (!replyIfPending() && wanting) scheduleNextTurn(MIN_TURN_MS)
      return
    }

    const playQueries =
      mode === 'intro' && reply.play.length === 0 ? FAST_SKIP_QUERIES : reply.play

    const [nextSong, voice] = await Promise.all([
      resolvePlayQueue(playQueries, lastSongId).catch((err: NcmError) => {
        halt(err.message)
        return null
      }),
      synthesizeSafely(reply.say),
    ])
    if (stopped) return

    if (playQueries.length > 0 && !nextSong) {
      console.warn(`[live] could not resolve any of: ${JSON.stringify(playQueries)}`)
    }
    if (voice) {
      console.log(`[live] tts ${voice.cached ? 'cached' : 'fresh'} ${voice.bytes}B -> ${voice.url}`)
    }

    // Paused while this was being prepared: stay quiet unless they asked.
    if (!wanting && mode !== 'reply') {
      turnInFlight = false
      replyIfPending()
      return
    }

    // In reply mode, the listener explicitly asked — swap even mid-song.
    const forceSwap = mode === 'reply'
    const startedAtIntro = tryStartNextSong(nextSong, forceSwap)

    speakLine(reply, voice, () => {
      if (!startedAtIntro) tryStartNextSong(nextSong, forceSwap)
      finishTurn(turnStart)
    })
  }

  async function fastSkipNow() {
    if (fastSkipInFlight) return
    fastSkipInFlight = true
    wanting = true
    errorMessage = undefined
    // Silence the old line and the old song at once, then look for the next.
    endSpeech?.()
    void player.stop()
    clearNextTurn()
    publishPlayer()

    const rotatedQueries = [
      ...FAST_SKIP_QUERIES.slice(fastSkipCursor),
      ...FAST_SKIP_QUERIES.slice(0, fastSkipCursor),
    ]
    fastSkipCursor = (fastSkipCursor + 1) % Math.max(1, FAST_SKIP_QUERIES.length)

    console.log('[live] fast skip: resolving next song without DJ turn')
    const nextSong = await resolvePlayQueue(rotatedQueries, lastSongId).catch((err: NcmError) => {
      halt(err.message)
      return null
    })
    fastSkipInFlight = false

    if (stopped) return
    if (nextSong && tryStartNextSong(nextSong, false)) {
      runImmediatelyAfterTurn = false
      void speakSkipIntro(nextSong)
      return
    }

    console.warn('[live] fast skip could not resolve a quick song; falling back to DJ turn')
    if (turnInFlight) {
      runImmediatelyAfterTurn = true
    } else if (wanting) {
      scheduleNextTurn(0)
    }
  }

  async function speakSkipIntro(song: NcmSong) {
    if (turnInFlight || stopped) return
    turnInFlight = true
    const turnStart = Date.now()
    const artist = song.artists.join(', ')

    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
      userInput: `The listener skipped into "${song.name}" by ${artist}. Say a short DJ intro for this exact track. Do not choose another song; play must be [].`,
      historyLimit: 4,
    })
    const directive = buildDjDirective({
      nowPlaying: { title: song.name, artist },
      mode: 'mid-song',
    })

    let reply: DjReply | null = null
    try {
      const result = await runLlm(directive, {
        systemPrompt: ctx.systemPrompt,
        timeoutMs: CLAUDE_TIMEOUT_MS,
      })
      if (result.ok) reply = parseDjReply(result.text ?? '')
      if (!result.ok || !reply) {
        console.warn('[live] skip intro failed; using fallback line')
      }
    } catch (err) {
      console.warn('[live] skip intro threw:', (err as Error).message)
    }

    const line: DjReply =
      reply ??
      ({
        say: `Switching it up now with ${song.name} by ${artist}. Let this one reset the room.`,
        play: [],
        reason: 'Fallback skip intro.',
        segue: '',
      } satisfies DjReply)

    const voice = await synthesizeSafely(line.say)
    if (stopped) return
    if (!wanting) {
      turnInFlight = false
      replyIfPending()
      return
    }
    speakLine(line, voice, () => finishTurn(turnStart))
  }

  function tryStartNextSong(next: NcmSong | null, force: boolean): boolean {
    if (!next) return false
    if (!force && (!wanting || player.hasTrack)) return false
    if (next.id === lastSongId && player.hasTrack) return false

    const song: Song = {
      id: next.id,
      title: next.name,
      artist: next.artists.join(', '),
      album: next.album,
      durationSec: next.durationSec,
      positionSec: 0,
    }
    wanting = true
    lastSongId = next.id
    currentSong = { title: song.title, artist: song.artist }
    hub.emit({ type: 'song', song })
    void player.play(next)
    void publishLyrics(next.id)
    // Persist the played song as a type='song' row so the prompt can
    // build a "do not repeat" list across sessions. Direct DB insert,
    // not via hub.emit — clients don't need this in the timeline UI.
    messagesRepo.insert({
      id: `song-${Date.now()}-${next.id}`,
      ts: Math.floor((Date.now() - hub.sessionStartedAt) / 1000),
      type: 'song',
      text: `${song.title} — ${song.artist}`,
      status: 'done',
      songId: next.id,
    })
    console.log(`[live] started: ${song.title} - ${song.artist}`)
    return true
  }

  // Lyrics are a nicety: a failure here never touches playback.
  async function publishLyrics(songId: string) {
    const lyrics = await getLyrics(songId).catch((err: Error) => {
      console.warn('[live] lyrics failed:', err.message)
      return { songId, status: 'none' as const, lines: [] }
    })
    // Another song may have started while this was loading.
    if (!stopped && lastSongId === songId) hub.emit({ type: 'lyrics', lyrics })
  }

  // Turns the music down, plays a voice file, and turns the music back up.
  // `onDone` runs exactly once: when the clip ends or the returned function
  // cuts it off. `onFailed` runs instead if the clip cannot be played.
  function startClip(file: string, onDone: () => void, onFailed: () => void): () => void {
    let clip: VoiceClip | null = null
    let over = false
    const end = () => {
      if (over) return
      over = true
      clip?.stop()
      void player.duck(false)
      onDone()
    }
    void player.duck(true).then(async () => {
      if (over) return
      clip = playVoice(file, player.volume)
      const ok = await clip.done
      if (over) return
      if (ok) end()
      else {
        void player.duck(false)
        onFailed()
      }
    })
    return end
  }

  function speakLine(reply: DjReply, voice: SynthResult | null, onDone: () => void) {
    // A replayed clip may still be running.
    endSpeech?.()
    const id = `live-${Date.now()}`
    const ts = Math.floor((Date.now() - hub.sessionStartedAt) / 1000)
    const wordCount = reply.say.split(/\s+/).filter(Boolean).length
    // Fish returns 128 kbps MP3, so the size gives the length.
    const perWordMs = voice ? (voice.bytes * 8) / 128 / Math.max(1, wordCount) : PER_WORD_MS

    hub.emit({ type: 'tts_state', state: 'speaking' })
    hub.emit({
      type: 'message_new',
      message: {
        id,
        ts,
        type: 'dj_say',
        text: reply.say,
        status: 'speaking',
        highlightWord: 0,
        ...(voice && { audioUrl: voice.url }),
      },
    })

    const timers: ReturnType<typeof setTimeout>[] = []
    for (let w = 0; w < wordCount; w++) {
      timers.push(
        setTimeout(() => hub.emit({ type: 'message_word', id, wordIdx: w }), w * perWordMs),
      )
    }

    let over = false
    const done = () => {
      if (over) return
      over = true
      timers.forEach((t) => clearTimeout(t))
      endSpeech = null
      hub.emit({ type: 'message_done', id })
      hub.emit({ type: 'tts_state', state: 'idle' })
      if (!stopped) onDone()
    }
    // Without audio, hold the line on screen for a reading pace instead.
    const readSilently = () => {
      timers.push(setTimeout(done, wordCount * PER_WORD_MS))
      endSpeech = done
    }

    if (voice) endSpeech = startClip(voice.absPath, done, readSilently)
    else readSilently()
  }

  function replayClip(file: string) {
    // A line being spoken live ends first; its turn then carries on as usual.
    endSpeech?.()
    hub.emit({ type: 'tts_state', state: 'speaking' })
    const done = () => {
      endSpeech = null
      hub.emit({ type: 'tts_state', state: 'idle' })
    }
    endSpeech = startClip(file, done, done)
  }

  hub.emit({ type: 'song', song: FALLBACK_SONG })
  // Silence anything left playing from a previous run.
  void player.stop()

  return async () => {
    stopped = true
    clearNextTurn()
    endSpeech?.()
    unsubscribeSongEnded()
    unsubscribeUserMessage()
    unsubscribeControl()
    await player.close()
  }
}
