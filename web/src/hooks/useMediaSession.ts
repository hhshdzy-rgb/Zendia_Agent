import { useEffect, useRef } from 'react'
import type { Song } from '../types'

// Bridges Zendia to the OS media session, so the current track shows up on
// the phone's lock screen / notification shade and the hardware + system
// buttons (headphone pinch, car stereo, watch) drive playback.
//
// Two things worth knowing about this integration:
//
// 1. There are TWO audio elements in the player — music and DJ voice — and
//    they overlap on purpose (the voice rides over the song intro, music
//    ducked underneath). The media session must always describe the SONG.
//    The DJ voice is an overlay, not a track, so it never touches metadata.
//
// 2. We register explicit action handlers rather than letting the browser
//    apply its default "pause the active element" behavior. Default handling
//    would only reach whichever element the browser considers active — often
//    the TTS clip — leaving the music playing after a lock-screen pause.
//    Our handlers route through the player's own play/pause, which stops
//    both.
//
// Deliberately NOT wired:
// - `previoustrack`: this is a live stream, there is no going back.
// - `seekto` / `seekbackward` / `seekforward`: the app itself exposes no
//   scrub affordance, and seeking to the end would fire `ended` → a real
//   server-side song handoff. Skip is the intended forward control.

type Options = {
  song: Song
  paused: boolean
  positionSec: number
  durationSec: number
  onPlay: () => void
  onPause: () => void
  onSkip: () => void
}

const FALLBACK_ARTWORK: MediaImage[] = [
  { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
]

// NCM cover URLs take a `?param=WxH` resize hint (its own separator is `y`).
// Offering several sizes lets each surface pick what it needs — a watch
// complication and a car head unit want very different pixel counts.
function buildArtwork(artworkUrl: string | undefined): MediaImage[] {
  if (!artworkUrl) return FALLBACK_ARTWORK
  const sep = artworkUrl.includes('?') ? '&' : '?'
  return [96, 256, 512].map((px) => ({
    src: `${artworkUrl}${sep}param=${px}y${px}`,
    sizes: `${px}x${px}`,
    type: 'image/jpeg',
  }))
}

export function useMediaSession({
  song,
  paused,
  positionSec,
  durationSec,
  onPlay,
  onPause,
  onSkip,
}: Options) {
  // Handlers are registered once and read the latest callbacks through refs.
  // Re-registering on every render would churn the session for no reason.
  const onPlayRef = useRef(onPlay)
  const onPauseRef = useRef(onPause)
  const onSkipRef = useRef(onSkip)

  // Deliberately no dep array: this runs after every render to keep the refs
  // pointing at the current closures. Effect rather than a plain assignment
  // because writing a ref during render is not allowed.
  useEffect(() => {
    onPlayRef.current = onPlay
    onPauseRef.current = onPause
    onSkipRef.current = onSkip
  })

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession

    const bind = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn)
      } catch {
        // Older WebKit throws on unsupported actions instead of ignoring
        // them. A missing lock-screen button is not worth breaking playback.
      }
    }

    bind('play', () => onPlayRef.current())
    bind('pause', () => onPauseRef.current())
    // Android's notification shade offers a dismiss/stop affordance; treat it
    // as a pause. Zendia has no "off" state — the station keeps broadcasting.
    bind('stop', () => onPauseRef.current())
    bind('nexttrack', () => onSkipRef.current())

    return () => {
      for (const action of ['play', 'pause', 'stop', 'nexttrack'] as const) {
        try {
          ms.setActionHandler(action, null)
        } catch {
          // ignore — same reason as bind()
        }
      }
      ms.metadata = null
      ms.playbackState = 'none'
    }
  }, [])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title,
      artist: song.artist,
      album: song.album,
      artwork: buildArtwork(song.artworkUrl),
    })
  }, [song.title, song.artist, song.album, song.artworkUrl])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.playbackState = paused ? 'paused' : 'playing'
  }, [paused])

  // Progress bar on the lock screen. Whole seconds only — `positionSec` ticks
  // on every `timeupdate` (~4Hz) and the OS UI cannot show more precision
  // than that anyway.
  const wholeSec = Math.floor(positionSec)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    if (typeof navigator.mediaSession.setPositionState !== 'function') return
    // Duration is 0 until `loadedmetadata`, and Infinity for a live stream.
    // setPositionState throws on either, and on position > duration.
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      navigator.mediaSession.setPositionState(undefined)
      return
    }
    try {
      navigator.mediaSession.setPositionState({
        duration: durationSec,
        position: Math.min(Math.max(0, wholeSec), durationSec),
        playbackRate: 1,
      })
    } catch {
      // A rejected position state just means no progress bar.
    }
  }, [wholeSec, durationSec])
}
