import { useCallback, useEffect, useRef, useState } from 'react'
import { createMockStream, createWebSocketStream, type ServerEvent } from '../lib/stream'
import { positionAt } from '../lib/position'
import type { ClientEvent, PlayerState } from '../types'

const INITIAL: PlayerState = {
  sessionStartedAt: Date.now(),
  speaking: false,
  language: 'zh',
  thinking: false,
  song: { title: '', artist: '', album: '', durationSec: 0, positionSec: 0 },
  player: { playing: false, volume: 1 },
  messages: [],
}

// Default: connect to the real Node server (via Vite proxy in dev,
// same-origin in prod). Set VITE_USE_MOCK=true to keep the in-browser
// scripted demo (e.g. for offline UI work or CI screenshots).
const USE_MOCK = import.meta.env.VITE_USE_MOCK === 'true'

export type PlayerStream = {
  state: PlayerState
  send: (event: ClientEvent) => void
  /** True while the WS is open. Mock stream is always true. */
  connected: boolean
}

export function usePlayerStream(): PlayerStream {
  const [state, setState] = useState<PlayerState>(INITIAL)
  const [connected, setConnected] = useState(false)
  const sendRef = useRef<(event: ClientEvent) => void>(() => {})

  useEffect(() => {
    const wsProto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const stream = USE_MOCK
      ? createMockStream()
      : createWebSocketStream(`${wsProto}://${window.location.host}/stream`)

    sendRef.current = stream.send

    const unsubscribe = stream.subscribe((e) => {
      setState((prev) => reduce(prev, e))
    })
    const unsubscribeConn = stream.onConnectionChange(setConnected)

    return () => {
      unsubscribe()
      unsubscribeConn()
      stream.close()
      sendRef.current = () => {}
    }
  }, [])

  const send = useCallback((event: ClientEvent) => {
    // The server does not say which line a replay is playing, so note it here.
    if (event.type === 'replay') {
      setState((prev) => ({ ...prev, replay: { id: event.id, started: false } }))
    }
    sendRef.current(event)
  }, [])
  return { state, send, connected }
}

function reduce(state: PlayerState, e: ServerEvent): PlayerState {
  switch (e.type) {
    case 'hello':
      return {
        ...state,
        sessionStartedAt: e.sessionStartedAt,
        ...(e.weather ? { weather: e.weather } : {}),
      }
    case 'weather':
      return { ...state, weather: e.weather }
    case 'language':
      return { ...state, language: e.language }
    case 'picks':
      return { ...state, picks: e.picks }
    case 'next_song':
      return { ...state, nextSong: e.next }
    case 'song':
      return {
        ...state,
        song: e.song,
        progressAt: undefined,
        lyrics: state.lyrics?.songId === e.song.id ? state.lyrics : undefined,
      }
    case 'lyrics':
      return { ...state, lyrics: e.lyrics }
    case 'song_progress':
      return {
        ...state,
        song: { ...state.song, positionSec: e.positionSec, durationSec: e.durationSec },
        progressAt: performance.now(),
      }
    case 'player': {
      if (e.player.playing) return { ...state, player: e.player }
      // Pausing: hold the position where it had got to.
      return {
        ...state,
        player: e.player,
        song: { ...state.song, positionSec: positionAt(state, performance.now()) },
        progressAt: undefined,
      }
    }
    case 'tts_state':
      // tts_state always supersedes any pending "thinking" — by the time
      // the DJ is speaking (or fully idle) the spinner should be gone.
      return {
        ...state,
        speaking: e.state === 'speaking',
        thinking: false,
        // A replay is over at the first silence after it began; a silence
        // before that is the line it interrupted.
        replay:
          e.state === 'speaking'
            ? state.replay && { ...state.replay, started: true }
            : state.replay?.started
              ? undefined
              : state.replay,
      }
    case 'dj_thinking':
      return { ...state, thinking: e.on }
    case 'message_new':
      if (state.messages.some((m) => m.id === e.message.id)) {
        // Already shown; a card may have changed while the page was away.
        if (!e.message.a2ui) return state
        return {
          ...state,
          messages: state.messages.map((m) => (m.id === e.message.id ? e.message : m)),
        }
      }
      return {
        ...state,
        messages: [...state.messages, e.message],
        // A new spoken line takes over from a replay.
        replay: e.message.status === 'speaking' ? undefined : state.replay,
      }
    case 'message_a2ui':
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.id === e.id ? { ...m, a2ui: [...(m.a2ui ?? []), ...e.messages] } : m,
        ),
      }
    case 'message_word':
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.id === e.id ? { ...m, highlightWord: e.wordIdx } : m,
        ),
      }
    case 'message_done':
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.id === e.id ? { ...m, status: 'done', highlightWord: undefined } : m,
        ),
      }
    default:
      // A newer server can send events that a cached, older page has never
      // heard of. `satisfies never` still flags a known event left unhandled.
      e satisfies never
      return state
  }
}
