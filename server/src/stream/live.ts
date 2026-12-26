import { randomUUID } from 'node:crypto'
import { isDisliked } from '../blocklist.js'
import { runLlm } from '../llm.js'
import { buildContext } from '../context.js'
import { buildDjDirective, parseDjReply, type DjReply } from '../dj-contract.js'
import type { Control, Hub } from '../hub.js'
import { getLyrics, NcmError, searchSong, type NcmSong } from '../ncm.js'
import { Player } from '../player.js'
import { buildCard, closeCard as closedCard, type CardStatus } from '../choice-card.js'
import { findRequested, matchPick, type Found, type SongPick } from '../song-request.js'
import { cachedClipPath, synthesize, type SynthResult } from '../tts.js'
import type { A2uiAction, Language, Song, TrackCard } from '../types.js'
import { playVoice, type VoiceClip } from '../voice.js'
import { getWeather } from '../weather.js'
import { messagesRepo, playsRepo, type PlayOutcome, type PlaySource } from '../db.js'
import { historyNote, recallSong, skyOf, slotOf } from '../history.js'

// Live DJ runtime:
// 1. build context + directive
// 2. call the model and parse { say, play, reason, segue }
// 3. resolve the next song and synthesize DJ voice
// 4. play both on this computer and mirror song/message events over the hub
//
// Opening the page offers three songs to start with. Only the one chosen is
// played; the offer is dropped as soon as anything starts.
//
// A song asked for by name is searched for before the DJ says anything about
// it. Errors the listener should know of: 600, that recording cannot be played
// (a card then offers others to choose from); 601, the network let us down.
//
// A song marked "not for me" is never picked again, nor used as a stand-in;
// asking for it by name still plays it.
//
// A song the model picks is played only if a result has its title and one of
// its performers; anything else is passed over, not put on in its place.
//
// While one song plays, the next is picked and its introduction voiced, so that
// skipping or reaching the end starts it at once. The DJ voice rides over the
// new track's intro instead of leaving a silence.
//
// The songs picked that way take turns: one they liked before, out of the
// records, then one the model suggests. Each play is written down with the
// hour, the weather and how it ended, which is what the choosing goes by.

const PER_WORD_MS = 240
const PAUSE_BETWEEN_MS = Number(process.env.ZENDIA_DJ_PAUSE_MS ?? 180_000)
const MIN_TURN_MS = Number(process.env.ZENDIA_DJ_MIN_TURN_MS ?? 8000)
// Wait before trying again when a turn ends with nothing to play.
const RETRY_MS = 30_000
const MAX_PLAYBACK_FAILURES = 3
const CLAUDE_TIMEOUT_MS = 30_000
// A Chinese character takes about as long to say as an English word.
const SPOKEN_UNIT = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[A-Za-z0-9\u00c0-\u024f'’]+/g
// Songs heard this recently are passed over while there is anything else.
const RECENT_SONGS = 20
// As far back as a song still counts as heard before.
const HEARD_SONGS = 5000
// A song skipped unheard after this long was failing to load.
const LOAD_GRACE_MS = 6000
// Offered on the start screen.
const PICKS = 3
// Shown until the listener presses play and the first pick starts.
const FALLBACK_SONG: Song = {
  title: 'Start',
  artist: 'Zendia',
  album: 'Demo',
  durationSec: 0,
  positionSec: 0,
}

async function synthesizeSafely(text: string, language: Language): Promise<SynthResult | null> {
  try {
    return await synthesize(text, language)
  } catch (err) {
    console.warn('[live] tts failed:', (err as Error).message)
    return null
  }
}

const label = (pick: SongPick) => `${pick.title} - ${pick.artists.join(' / ')}`

const songIds = (songs: Array<{ songId: string | null }>) =>
  new Set(songs.flatMap((s) => (s.songId ? [s.songId] : [])))

/**
 * First playable match across the picks that is in neither `recent` nor `heard`;
 * failing that, the first that is only `heard` as `older`, and the first recent
 * one as `repeat`. Disliked songs are passed over, and
 * `disliked` says one was. Throws only for errors that will not fix
 * themselves; `onError` hears of the others.
 */
async function resolvePlayQueue(
  picks: SongPick[],
  excludeId: string | undefined,
  recent: ReadonlySet<string> = new Set(),
  onError?: () => void,
  heard: ReadonlySet<string> = new Set(),
): Promise<{
  fresh: NcmSong | null
  older: NcmSong | null
  repeat: NcmSong | null
  disliked: boolean
}> {
  let older: NcmSong | null = null
  let repeat: NcmSong | null = null
  let disliked = false
  for (const pick of picks) {
    const query = `${pick.title} ${pick.artists[0]}`
    let hits
    try {
      // The right recording is often not among the first few.
      hits = await searchSong(query, 20)
    } catch (err) {
      if (err instanceof NcmError && err.fatal) throw err
      console.warn(`[live] ncm search threw for "${query}":`, (err as Error).message)
      onError?.()
      continue
    }
    const matched = matchPick(hits, pick)
    if (matched.length === 0) {
      const found = hits.slice(0, 3).map((h) => `${h.name} - ${h.artists.join(' / ')}`)
      console.log(`[live] no match for ${label(pick)}; found: ${found.join('; ') || 'nothing playable'}`)
    }
    const allowed = matched.filter((h) => !isDisliked(h))
    disliked ||= allowed.length < matched.length
    const playable = allowed.filter((h) => h.id !== excludeId)
    const fresh = playable.find((h) => !recent.has(h.id) && !heard.has(h.id))
    if (fresh) return { fresh, older, repeat, disliked }
    older ??= playable.find((h) => !recent.has(h.id)) ?? null
    repeat ??= playable[0] ?? null
  }
  return { fresh: null, older, repeat, disliked }
}

/** Null when the model failed or did not answer in the agreed shape. */
async function askDj(
  directive: string,
  systemPrompt: string,
  webSearch = false,
  onCallFailed?: () => void,
): Promise<DjReply | null> {
  try {
    const result = await runLlm(directive, { systemPrompt, webSearch, timeoutMs: CLAUDE_TIMEOUT_MS })
    if (!result.ok) {
      console.warn(`[live] model failed in ${result.durationMs}ms:`, result.error?.slice(0, 200))
      onCallFailed?.()
      return null
    }
    const reply = parseDjReply(result.text ?? '')
    if (!reply) {
      console.warn('[live] reply did not match contract:', result.text?.slice(0, 200))
      return null
    }
    console.log(
      `[live] model ok in ${result.durationMs}ms, ${result.searches ?? 0} searches, ${reply.say.length} chars, play=${JSON.stringify(reply.play)}${reply.want ? ` want=${JSON.stringify(reply.want)}` : ''}`,
    )
    return reply
  } catch (err) {
    console.warn('[live] generation threw:', (err as Error).message)
    onCallFailed?.()
    return null
  }
}

type Intro = { line: DjReply; voice: SynthResult | null; language: Language }
// The song comes first, so a skip can start it while its intro is still coming.
type Upcoming = { song: Promise<NcmSong | null>; intro: Promise<Intro | null> }

// What the DJ says, in words that need no names when the language is English.
const SORRY = {
  // Another version is going on in its place.
  nothing: (language: Language, asked: string, offering: boolean) =>
    language === 'en'
      ? `Sorry, that one isn't licensed here and can't be played. ${offering ? 'Pick one of these, or write your own.' : 'Tell me another one.'}`
      : `抱歉，${asked || '这首歌'}无版权，无法播放。${offering ? '这几首能放，挑一个，或者自己写一首。' : '想听别的，直接告诉我。'}`,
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
  // Each turn takes a number; a skip makes the older turns drop their work.
  let turn = 0
  let runImmediatelyAfterTurn = false
  // The next song, being picked or ready. A newer draft replaces an older one.
  let upcoming: Upcoming | null = null
  let draft = 0
  // The songs on the start screen, being chosen or chosen; empty if that failed.
  let offered: Promise<NcmSong[]> | null = null
  let offerFailed = false
  // The offered song to open with, until it is playing.
  let opening: NcmSong | null = null
  // Set by switching language after this song was introduced: nothing more is
  // said about it unprompted, and the new language starts with the next one.
  let keepQuiet = false
  // Latest unanswered user chat. Set by onUserMessage; consumed by the next
  // generateTurn (and immediately cleared so we don't keep replying to it).
  // Multiple messages arriving while a turn is in flight collapse to the
  // most recent — earlier ones still appear in the timeline but only the
  // last gets a dedicated DJ reply.
  let pendingUserMessage: string | null = null
  // Ends the line being spoken right now (live or replayed), if any.
  let endSpeech: (() => void) | null = null
  // Card for a song that has started and has not been shown yet. The next DJ
  // line takes it; flushTrackCard shows it alone when no line is coming.
  let pendingTrack: TrackCard | null = null
  let nextTurnTimer: ReturnType<typeof setTimeout> | null = null
  // The card offering other songs, while it can still be used.
  let card: { id: string; language: Language; songs: Map<string, NcmSong> } | null = null

  const closeCard = (status: CardStatus) => {
    if (!card) return
    hub.emit({ type: 'message_a2ui', id: card.id, messages: closedCard(card.id, card.language, status) })
    card = null
  }

  const showCard = (songs: NcmSong[], asked: string, language: Language) => {
    closeCard({ kind: 'expired' })
    const id = `choices-${Date.now()}`
    hub.emit({
      type: 'message_new',
      message: {
        id,
        ts: Math.floor((Date.now() - hub.sessionStartedAt) / 1000),
        type: 'choices',
        text: '',
        status: 'done',
        a2ui: buildCard(id, language, asked, songs),
      },
    })
    card = { id, language, songs: new Map(songs.map((s) => [s.id, s])) }
  }

  // Where a song came from: the model's suggestion unless noted here.
  const origins = new WeakMap<NcmSong, PlaySource>()
  // The last song put on came out of the records, so the next one is new.
  let recalledLast = false
  // The record of the song that is on.
  let record: {
    id: number
    startedAt: number
    heard: boolean
    positionSec: number
    at: number
  } | null = null

  const openRecord = (next: NcmSong, source: PlaySource) => {
    const now = Date.now()
    const id = playsRepo.add({
      songId: next.id,
      originalId: next.originalId,
      title: next.name,
      artists: next.artists,
      album: next.album,
      durationSec: next.durationSec,
      ...(next.coverUrl && { coverUrl: next.coverUrl }),
      source,
      slot: slotOf(new Date()),
    })
    record = { id, startedAt: now, heard: false, positionSec: 0, at: now }
    void getWeather()
      .then((weather) => {
        if (weather) playsRepo.setWeather(id, skyOf(weather.code), weather.tempC)
      })
      .catch((err: Error) => console.warn('[live] no weather for the record:', err.message))
  }

  // Writes down how the song that is on came to an end.
  const closeRecord = (outcome: PlayOutcome) => {
    if (!record) return
    const { id, startedAt, heard, positionSec, at } = record
    record = null
    // The position is only read every couple of seconds.
    const since = player.playing ? Math.min(2, (Date.now() - at) / 1000) : 0
    const unloaded = !heard && Date.now() - startedAt > LOAD_GRACE_MS
    playsRepo.end(
      id,
      outcome === 'skipped' && unloaded ? 'error' : outcome,
      heard ? positionSec + since : 0,
    )
  }

  // Every change of the next song goes through here, so the page shows it.
  const setUpcoming = (value: Upcoming | null) => {
    upcoming = value
    hub.setNextSong({ title: null })
    void value?.song.then((song) => {
      if (upcoming === value && !stopped) hub.setNextSong(song ? { title: song.name } : null)
    })
  }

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
      if (record) Object.assign(record, { heard: true, positionSec, at: Date.now() })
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
    onEnded: () => {
      closeRecord('finished')
      hub.requestHandoff('ended')
    },
    onError: (error) => {
      // A failed pause leaves the song on; only a lost song ends its record.
      if (!player.hasTrack) closeRecord('error')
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
    if (!wanting) {
      // Nothing is choosing while paused.
      if (!upcoming) hub.setNextSong(null)
      return
    }
    if (!upcoming && player.hasTrack) prepareNext()
    if (!player.hasTrack) {
      scheduleNextTurn(songEndedMeanwhile ? 0 : RETRY_MS)
      return
    }
    scheduleNextTurn(Math.max(PAUSE_BETWEEN_MS, MIN_TURN_MS - (Date.now() - turnStart)))
  }

  const unsubscribeSongEnded = hub.onSongEnded(() => {
    if (hub.getHandoffReason() === 'skip') {
      skipToNext()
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
    // They have moved on from the choices.
    closeCard({ kind: 'expired' })
    setUpcoming(null)
    draft++
    console.log(`[live] user message: ${JSON.stringify(text.slice(0, 60))}`)
    // Cut the current line so the reply is not kept waiting.
    endSpeech?.()
    if (!turnInFlight) scheduleNextTurn(0)
  })

  const unsubscribeControl = hub.onControl((control) => handleControl(control))

  // Nothing is chosen until someone is there to see it.
  const unsubscribeListener = hub.onListenerJoined(() => {
    if (lastSongId === undefined && (!offered || offerFailed)) offerSongs()
  })

  function handleControl(control: Control) {
    switch (control.type) {
      case 'set_volume':
        void player.setVolume(control.volume)
        return
      case 'play_pick':
        void playPick(control.id)
        return
      case 'a2ui_action':
        useCard(control.action)
        return
      case 'set_language':
        // The line being spoken finishes; the one waiting is written again.
        if (upcoming) upcoming.intro = draftIntro(upcoming.song)
        // Still waiting for its introduction: it gets one, in the new language.
        keepQuiet = player.hasTrack && !pendingTrack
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

  // A button on the card: one of its songs, or one they wrote themselves.
  function useCard({ name, surfaceId, context }: A2uiAction) {
    // An older card, or one already used on another page.
    if (!card || surfaceId !== card.id) return
    if (name === 'pick_candidate') {
      const song = card.songs.get(String(context?.songId))
      if (!song) return
      closeCard({ kind: 'picked', song })
      // It plays now, and is introduced like any other.
      setUpcoming({ song: Promise.resolve(song), intro: Promise.resolve(null) })
      draft++
      skipToNext()
    } else if (name === 'request_song') {
      const text = typeof context?.text === 'string' ? context.text.trim().slice(0, 100) : ''
      if (!text) return
      closeCard({ kind: 'typed', text })
      // The same as asking in the chat box.
      hub.handleClientEvent({
        type: 'user_message',
        text: `${hub.getLanguage() === 'en' ? 'Play' : '点歌'}：${text}`,
        clientMsgId: randomUUID(),
      })
    }
  }

  const generateTurn = async () => {
    if (stopped || turnInFlight) return
    if (!wanting && pendingUserMessage === null) return
    if (pendingUserMessage === null && !player.hasTrack) return introduceNext()
    if (pendingUserMessage === null && keepQuiet) return scheduleNextTurn(PAUSE_BETWEEN_MS)
    turnInFlight = true
    const mine = ++turn
    const turnStart = Date.now()

    // Consume any pending user message — if present, this turn becomes
    // a direct reply (mode = 'reply') instead of a normal broadcast turn.
    const userMessage = pendingUserMessage
    pendingUserMessage = null
    const mode = userMessage ? 'reply' : 'mid-song'
    const language = hub.getLanguage()

    // Weather goes into context every turn so the model can use it as a
    // silent signal for song selection. The
    // persona governs whether it's spoken aloud — only on the first
    // intro of the session, otherwise it shapes picks invisibly.
    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
    })
    const recentlyPlayed = messagesRepo.recentSongs(RECENT_SONGS).map((s) => s.text)
    const directive = buildDjDirective({
      ...(currentSong ? { nowPlaying: currentSong } : {}),
      mode,
      language,
      ...(userMessage ? { userMessage } : {}),
      ...(recentlyPlayed.length > 0 ? { recentlyPlayed } : {}),
    })
    const reply = await askDj(
      directive,
      userMessage
        ? `${ctx.systemPrompt}${historyNote(weather)}\n\n---\n\n# User input\n\nThe listener just said: "${userMessage}"`
        : ctx.systemPrompt,
      false,
      () => {
        if (userMessage && mine === turn) notify(601, '网络错误，请稍后再试')
      },
    )

    if (stopped) return
    // Skipped while the model was thinking: what it said is about the old song.
    if (mine !== turn) {
      pendingUserMessage ??= userMessage
      return
    }
    if (!reply) {
      turnInFlight = false
      // If this was a reply turn (user message in flight), drop the
      // "thinking…" indicator so the UI doesn't hang on it.
      if (mode === 'reply') hub.emit({ type: 'dj_thinking', on: false })
      // Their message dropped the next song; choose one again.
      if (!upcoming && wanting && player.hasTrack) prepareNext()
      if (!replyIfPending() && wanting) scheduleNextTurn(MIN_TURN_MS)
      return
    }

    // Set when searching itself failed, which is not the song being unavailable.
    let searchFailed = false
    const want = userMessage ? reply.want : undefined
    let found: Found = { song: null, unavailable: false, others: [] }
    // None of the model's own suggestions can go on: not there, or disliked.
    // Nothing they named was refused, so licensing is not mentioned.
    let noneFit = false
    try {
      if (want) {
        // What is already on is no offer.
        found = await findRequested(
          want,
          (s) => isDisliked(s) || (player.hasTrack && s.id === lastSongId),
        )
      } else {
        const queued = await resolvePlayQueue(reply.play, lastSongId, undefined, () => {
          searchFailed = true
        })
        found.song = queued.fresh ?? queued.repeat
        noneFit = !found.song && reply.play.length > 0
      }
    } catch (err) {
      if (err instanceof NcmError && err.fatal) halt(err.message)
      else {
        console.warn('[live] search failed:', (err as Error).message)
        searchFailed = true
      }
    }
    if (stopped || mine !== turn) return
    const nextSong = found.song
    // Naming a song says they like it; a stand-in for it says nothing.
    if (want && nextSong && !found.unavailable) origins.set(nextSong, 'asked')
    // Only the listener is told; a pick of the DJ's own just goes unplayed.
    const offline = userMessage !== null && searchFailed && !nextSong
    const missing = userMessage !== null && found.unavailable && !offline
    const asked = want ? `${want.artist || want.originalArtist}版《${want.title}》`.replace(/^版/, '') : ''
    if (reply.play.length > 0 && !nextSong) {
      console.warn(`[live] could not resolve any of: ${reply.play.map(label).join('; ')}`)
    }
    if (offline) notify(601, '网络错误，请稍后再试')
    if (missing) {
      const offered = found.others.map((s) => `${s.name} - ${s.artists.join('、')}`)
      console.warn(`[live] 600: ${asked} -> offering ${offered.join('; ') || 'nothing'}`)
      notify(600, `抱歉，该曲无版权/无法播放${asked ? `：${asked}` : ''}`)
    }
    // A song they asked for is introduced in full, like any other.
    if (userMessage && nextSong && tryStartNextSong(nextSong, true)) {
      const wanted = wanting
      const intro = await currentIntro(nextSong, undefined, userMessage)
      if (stopped || !intro || mine !== turn) return
      // Paused, or they spoke again, while it was being written.
      if ((wanted && !wanting) || pendingUserMessage !== null) {
        flushTrackCard()
        turnInFlight = false
        hub.emit({ type: 'dj_thinking', on: false })
        replyIfPending()
        return
      }
      speakLine(intro.line, intro.voice, () => finishTurn(turnStart))
      return
    }

    // Nothing changed, so do not let the line written before the search stand.
    if (offline || missing) {
      reply.say = offline
        ? language === 'en'
          ? 'Sorry, the network let me down. Ask me again in a moment.'
          : '抱歉，网络出错了，待会儿再点一次。'
        : SORRY.nothing(language, asked, found.others.length > 0)
    } else if (userMessage && noneFit && !searchFailed) {
      reply.say =
        language === 'en'
          ? "I couldn't find anything fitting just now. Try asking another way."
          : '暂时挑不到合适的歌，换个说法试试。'
    }
    const voice = await synthesizeSafely(reply.say, language)
    if (stopped || mine !== turn) return
    // The language was switched while this was being made: make it again.
    if (language !== hub.getLanguage()) {
      pendingUserMessage ??= userMessage
      finishTurn(turnStart)
      return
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
      // The line that announced this song is already on screen.
      if (!startedAtIntro && tryStartNextSong(nextSong, forceSwap)) flushTrackCard()
      finishTurn(turnStart)
    })
    // Under the line that introduces it.
    if (missing) showCard(found.others, asked, language)
  }

  /** Asks the model for a playable song, a second time if none of the first can be. */
  async function pickSong(): Promise<NcmSong | null> {
    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
    })
    const recent = messagesRepo.recentSongs(RECENT_SONGS)
    const recentIds = songIds(recent)
    const heard = songIds(messagesRepo.recentSongs(HEARD_SONGS))
    const directive = buildDjDirective({
      ...(currentSong ? { nowPlaying: currentSong } : {}),
      mode: 'pick',
      ...(recent.length > 0 ? { recentlyPlayed: recent.map((s) => s.text) } : {}),
    })
    const system = ctx.systemPrompt + historyNote(weather)

    const failed: string[] = []
    let older: NcmSong | null = null
    let repeat: NcmSong | null = null
    for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
      const reply = await askDj(
        directive,
        failed.length > 0
          ? `${system}\n\n---\n\n# User input\n\nNone of these could be used, being unplayable or already heard: ${failed.join('; ')}. Suggest different songs.`
          : system,
      )
      if (!reply) break
      const found = await resolvePlayQueue(reply.play, lastSongId, recentIds, undefined, heard)
      if (found.fresh) return found.fresh
      older ??= found.older
      repeat ??= found.repeat
      failed.push(...reply.play.map(label))
    }
    return older ?? repeat
  }

  /** A song out of the records to play again, if one will do. */
  async function recall(): Promise<NcmSong | null> {
    const exclude = songIds(messagesRepo.recentSongs(RECENT_SONGS))
    if (lastSongId !== undefined) exclude.add(lastSongId)
    const song = recallSong(await getWeather(), exclude)
    if (song) {
      origins.set(song, 'recall')
      console.log(`[live] from the records: ${song.name}`)
    }
    return song
  }

  /** Up to three playable songs to start with, unheard ones first. */
  async function pickOffer(): Promise<NcmSong[]> {
    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
    })
    const recent = messagesRepo.recentSongs(RECENT_SONGS)
    const recentIds = songIds(recent)
    const directive = buildDjDirective({
      mode: 'lineup',
      ...(recent.length > 0 ? { recentlyPlayed: recent.map((s) => s.text) } : {}),
    })
    const system = ctx.systemPrompt + historyNote(weather)

    const fresh: NcmSong[] = []
    const repeats: NcmSong[] = []
    const failed: string[] = []
    // Once something else is playing, there is nothing left to offer.
    const wanted = () => fresh.length < PICKS && !stopped && lastSongId === undefined
    for (let attempt = 0; attempt < 2 && wanted(); attempt++) {
      const reply = await askDj(
        directive,
        failed.length > 0
          ? `${system}\n\n---\n\n# User input\n\nNone of these could be played: ${failed.join('; ')}. Suggest different songs.`
          : system,
      )
      if (!reply) break
      // A batch at a time: the page is waiting, and one search takes over a second.
      for (let i = 0; i < reply.play.length && wanted(); i += PICKS) {
        const batch = reply.play.slice(i, i + PICKS)
        const results = await Promise.all(
          batch.map((pick) => resolvePlayQueue([pick], undefined, recentIds)),
        )
        results.forEach((found, n) => {
          const song = found.fresh ?? found.repeat
          if (!song) failed.push(label(batch[n]!))
          else if (![...fresh, ...repeats].some((s) => s.id === song.id)) {
            ;(found.fresh ? fresh : repeats).push(song)
          }
        })
      }
    }
    return [...fresh, ...repeats].slice(0, PICKS)
  }

  function offerSongs() {
    offerFailed = false
    hub.emit({ type: 'picks', picks: { status: 'loading', songs: [] } })
    offered = pickOffer()
      .catch((err: Error) => {
        console.warn('[live] could not choose songs to offer:', err.message)
        if (err instanceof NcmError && err.fatal && !stopped) halt(err.message)
        return []
      })
      .then((songs) => {
        offerFailed = songs.length === 0
        console.log(`[live] offering: ${songs.map((s) => s.name).join(' / ') || 'nothing'}`)
        if (!stopped && lastSongId === undefined) {
          hub.emit({
            type: 'picks',
            picks: {
              status: offerFailed ? 'none' : 'ready',
              songs: songs.map((s) => ({
                id: s.id,
                title: s.name,
                artist: s.artists.join(', '),
                album: s.album,
                ...(s.coverUrl && { coverUrl: s.coverUrl }),
              })),
            },
          })
        }
        return songs
      })
  }

  // The listener chose one of the offered songs: it plays now.
  async function playPick(id: string) {
    if (lastSongId !== undefined || !offered) return
    const songs = await offered
    const chosen = songs.find((s) => s.id === id)
    // Something else may have started meanwhile.
    if (!chosen || stopped || lastSongId !== undefined) return
    origins.set(chosen, 'picked')
    opening = chosen
    setUpcoming(null)
    draft++
    skipToNext()
  }

  // What to put on next. To open with: the offered song they chose, or the first
  // of them if they pressed play instead. After that, a new choice each time.
  async function chooseNext(): Promise<NcmSong | null> {
    if (lastSongId === undefined && offered) {
      const songs = await offered
      // They may have asked for something else while it was being put together.
      if (lastSongId === undefined) opening ??= songs[0] ?? null
    }
    if (opening) return opening
    return (recalledLast ? null : await recall()) ?? pickSong()
  }

  // The introduction is looked up on the web and written for this exact track.
  async function writeIntro(
    song: NcmSong,
    userMessage?: string,
  ): Promise<Intro> {
    const language = hub.getLanguage()
    const artist = song.artists.join(', ')
    const weather = await getWeather()
    const ctx = buildContext({
      environment: {
        now: new Date(),
        ...(weather ? { weather: weather.text } : {}),
      },
      historyLimit: 4,
      userCorpus: false,
    })
    const directive = buildDjDirective({
      mode: 'announce',
      language,
      track: { title: song.name, artist, album: song.album },
      ...(userMessage ? { userMessage } : {}),
    })
    // Should searching fail, it is still worth asking without it.
    const line: DjReply = (await askDj(directive, ctx.systemPrompt, true)) ??
      (await askDj(directive, ctx.systemPrompt)) ?? {
        say:
          language === 'en'
            ? `Up next, ${song.name} by ${artist}.`
            : `接下来这首，是 ${artist} 的《${song.name}》。`,
        play: [],
        reason: 'Fallback intro.',
        segue: '',
      }
    return { line, voice: await synthesizeSafely(line.say, language), language }
  }

  // An introduction in the language set right now: the one that is ready if it
  // still matches, otherwise a new one.
  async function currentIntro(
    song: NcmSong,
    ready?: Promise<Intro | null>,
    userMessage?: string,
  ): Promise<Intro | null> {
    let intro = (await ready) ?? null
    while (!stopped && intro?.language !== hub.getLanguage()) {
      intro = await writeIntro(song, userMessage)
    }
    return intro
  }

  const couldNotPrepare = (err: Error) => {
    console.warn('[live] could not prepare the next song:', err.message)
    return null
  }

  function draftIntro(song: Promise<NcmSong | null>): Promise<Intro | null> {
    const mine = ++draft
    return song
      .then(async (found) => {
        // Not worth voicing if something newer has taken its place.
        if (!found || mine !== draft) return null
        const written = await writeIntro(found)
        console.log(`[live] next up: ${found.name} (${written.language})`)
        return written
      })
      .catch(couldNotPrepare)
  }

  // Gets the song after this one ready while this one plays.
  function prepareNext() {
    if (stopped) return
    const song = chooseNext().catch(couldNotPrepare)
    setUpcoming({ song, intro: draftIntro(song) })
  }

  // Puts on a new song and introduces it, using what was prepared if anything.
  async function introduceNext() {
    if (stopped || turnInFlight) return
    turnInFlight = true
    const mine = ++turn
    const turnStart = Date.now()
    const release = () => {
      turnInFlight = false
      hub.emit({ type: 'dj_thinking', on: false })
    }

    // Left in place until the song starts: a second skip, or a pause, keeps it.
    const prepared = upcoming
    hub.emit({ type: 'dj_thinking', on: true })
    let song = (await prepared?.song) ?? null
    // Marked "not for me" after it was prepared: drop it and its introduction.
    const stale = song !== null && isDisliked(song)
    if (stale) song = null
    if (!song) {
      try {
        song = await chooseNext()
      } catch (err) {
        if (!stopped && mine === turn) {
          release()
          halt((err as Error).message)
        }
        return
      }
    }
    if (stopped || mine !== turn) return

    // Paused, or the listener spoke, while we were choosing.
    if (!wanting || pendingUserMessage !== null) {
      release()
      replyIfPending()
      return
    }
    if (!song) {
      console.warn('[live] nothing playable to put on')
      release()
      errorMessage = '暂时挑不到能放的歌，稍后再试。'
      publishPlayer()
      scheduleNextTurn(RETRY_MS)
      return
    }
    // The music starts first; an intro that is not ready yet follows it in.
    setUpcoming(null)
    if (!tryStartNextSong(song, false)) {
      release()
      return
    }
    const intro = await currentIntro(song, stale ? undefined : prepared?.intro)
    if (stopped || !intro || mine !== turn) return
    if (!wanting || pendingUserMessage !== null) {
      flushTrackCard()
      release()
      replyIfPending()
      return
    }
    speakLine(intro.line, intro.voice, () => finishTurn(turnStart))
  }

  // Skip: silence the old line and the old song at once, then put on the next.
  function skipToNext() {
    closeRecord('skipped')
    wanting = true
    errorMessage = undefined
    endSpeech?.()
    void player.stop()
    clearNextTurn()
    publishPlayer()
    // Whatever is still being written belongs to the song just skipped.
    turn++
    turnInFlight = false
    runImmediatelyAfterTurn = false
    void introduceNext()
  }

  function tryStartNextSong(next: NcmSong | null, force: boolean): boolean {
    if (!next) return false
    if (!force && (!wanting || player.hasTrack)) return false
    if (next.id === lastSongId && player.hasTrack) return false
    // Whatever starts, the songs offered and not taken are forgotten.
    offered = null
    opening = null
    closeRecord('replaced')
    const source = origins.get(next) ?? 'dj'
    recalledLast = source === 'recall'
    openRecord(next, source)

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
    // A card still waiting belongs to the song before this one.
    flushTrackCard()
    pendingTrack = {
      title: song.title,
      artist: song.artist,
      album: song.album,
      ...(next.coverUrl && { coverUrl: next.coverUrl }),
    }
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
    keepQuiet = false
    prepareNext()
    return true
  }

  // A line of its own in the chat, with a code the listener can quote.
  function notify(code: 600 | 601, text: string) {
    hub.emit({
      type: 'message_new',
      message: {
        id: `error-${code}-${Date.now()}`,
        ts: Math.floor((Date.now() - hub.sessionStartedAt) / 1000),
        type: 'system',
        text: `错误 ${code} · ${text}`,
        status: 'done',
      },
    })
  }

  function flushTrackCard() {
    if (!pendingTrack) return
    hub.emit({
      type: 'message_new',
      message: {
        id: `track-${Date.now()}-${lastSongId}`,
        ts: Math.floor((Date.now() - hub.sessionStartedAt) / 1000),
        type: 'system',
        text: '',
        status: 'done',
        track: pendingTrack,
      },
    })
    pendingTrack = null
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
    const wordCount = reply.say.match(SPOKEN_UNIT)?.length ?? 0
    // Constant-bit-rate MP3, so the size gives the length.
    const perWordMs = voice
      ? (voice.bytes * 8) / voice.kbps / Math.max(1, wordCount)
      : PER_WORD_MS

    const track = pendingTrack
    pendingTrack = null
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
        ...(track && { track }),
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
    unsubscribeListener()
    await player.close()
  }
}
