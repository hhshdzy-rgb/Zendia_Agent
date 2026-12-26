// Music playback on this computer. ncm-cli drives mpv; this class remembers
// what we asked for and polls the CLI to find out when a track is over.

import {
  getPlaybackState,
  NcmError,
  pausePlayback,
  playSong,
  resumePlayback,
  setPlaybackVolume,
  stopPlayback,
  type NcmSong,
} from './ncm.js'

const POLL_MS = 2000
// Poll faster until the track is heard, so the volume is set soon after.
const START_POLL_MS = 500
// A track that never reaches "playing" within this window has failed to start.
const START_TIMEOUT_MS = 15_000
const DUCK_RATIO = 0.25

type Track = {
  song: Pick<NcmSong, 'id' | 'originalId'>
  startedAt: number
  heard: boolean
}

export type PlayerEvents = {
  onProgress: (positionSec: number, durationSec: number) => void
  /** Playing/paused changed. */
  onChange: () => void
  onEnded: () => void
  onError: (error: NcmError) => void
}

function asNcmError(err: unknown): NcmError {
  return err instanceof NcmError ? err : new NcmError((err as Error).message, false)
}

export class Player {
  private track: Track | null = null
  private paused = false
  private ducked = false
  private userVolume = 1
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private volumeQueued = false
  // Playback commands run one at a time so that, for example, a quick
  // pause/play pair cannot reach mpv in the wrong order.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly events: PlayerEvents) {}

  get playing(): boolean {
    return this.track !== null && !this.paused
  }

  /** True when a track is loaded, playing or paused. */
  get hasTrack(): boolean {
    return this.track !== null
  }

  get volume(): number {
    return this.userVolume
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task)
    this.queue = result.catch(() => {})
    return result
  }

  // ncm-cli rejects `volume` until the track is actually playing, so this does
  // nothing before then; the first poll that hears the track calls it again.
  private async applyVolume(): Promise<void> {
    if (!this.track?.heard) return
    const level = this.userVolume * (this.ducked ? DUCK_RATIO : 1)
    try {
      await setPlaybackVolume(level * 100)
    } catch (err) {
      console.warn('[player] could not set volume:', (err as Error).message)
    }
  }

  /** Replace whatever is playing. Resolves false if the CLI refused. */
  play(song: Pick<NcmSong, 'id' | 'originalId'>): Promise<boolean> {
    const track: Track = { song, startedAt: Date.now(), heard: false }
    this.track = track
    this.paused = false
    this.events.onChange()
    return this.run(async () => {
      if (this.track !== track || this.closed) return false
      try {
        // `stop` first: it clears the CLI's queue so tracks do not pile up.
        await stopPlayback()
        await playSong(song)
        track.startedAt = Date.now()
        this.schedulePoll()
        return true
      } catch (err) {
        if (this.track === track) this.track = null
        this.events.onChange()
        this.events.onError(asNcmError(err))
        return false
      }
    })
  }

  pause(): Promise<void> {
    if (!this.track || this.paused) return Promise.resolve()
    this.paused = true
    this.events.onChange()
    return this.run(async () => {
      try {
        await pausePlayback()
      } catch (err) {
        this.events.onError(asNcmError(err))
      }
    })
  }

  resume(): Promise<void> {
    if (!this.track || !this.paused) return Promise.resolve()
    this.paused = false
    this.track.startedAt = Date.now()
    this.track.heard = false
    this.events.onChange()
    return this.run(async () => {
      try {
        await resumePlayback()
        this.schedulePoll()
      } catch (err) {
        this.events.onError(asNcmError(err))
      }
    })
  }

  stop(): Promise<void> {
    this.track = null
    this.paused = false
    this.clearPoll()
    this.events.onChange()
    return this.run(async () => {
      try {
        await stopPlayback()
      } catch (err) {
        console.warn('[player] stop failed:', (err as Error).message)
      }
    })
  }

  setVolume(volume: number): Promise<void> {
    this.userVolume = Math.min(1, Math.max(0, volume))
    this.events.onChange()
    // Dragging the slider sends many values; one queued command reads the last.
    if (!this.track || this.volumeQueued) return Promise.resolve()
    this.volumeQueued = true
    return this.run(() => {
      this.volumeQueued = false
      return this.applyVolume()
    })
  }

  duck(on: boolean): Promise<void> {
    if (this.ducked === on) return Promise.resolve()
    this.ducked = on
    if (!this.track) return Promise.resolve()
    return this.run(() => this.applyVolume())
  }

  async close(): Promise<void> {
    await this.stop()
    this.closed = true
    this.clearPoll()
  }

  private clearPoll(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = null
  }

  private schedulePoll(): void {
    this.clearPoll()
    // Keep watching a paused track that was never heard: a pause sent before
    // mpv finished loading does not stick.
    if (this.closed || !this.track || (this.paused && this.track.heard)) return
    this.pollTimer = setTimeout(
      () => {
        this.pollTimer = null
        void this.run(() => this.poll())
      },
      this.track.heard ? POLL_MS : START_POLL_MS,
    )
  }

  private async poll(): Promise<void> {
    const track = this.track
    if (!track || this.closed || (this.paused && track.heard)) return
    let state
    try {
      state = await getPlaybackState()
    } catch (err) {
      console.warn('[player] state failed:', (err as Error).message)
      this.schedulePoll()
      return
    }
    // The user may have skipped or paused while the command was running.
    if (this.track !== track || (this.paused && track.heard)) return

    if (this.paused) {
      if (state.status === 'playing') {
        track.heard = true
        try {
          await pausePlayback()
        } catch (err) {
          this.events.onError(asNcmError(err))
        }
        return
      }
      if (Date.now() - track.startedAt < START_TIMEOUT_MS) this.schedulePoll()
      return
    }

    if (state.status === 'playing') {
      if (!track.heard) {
        track.heard = true
        await this.applyVolume()
        if (this.track !== track || this.paused) return
      }
      this.events.onProgress(state.position, state.duration)
    } else if (track.heard) {
      // The CLI says "stopped" for both paused and finished; only a finished
      // track is back at position 0.
      if (state.position > 0) {
        this.paused = true
        this.events.onChange()
        return
      }
      this.track = null
      this.events.onChange()
      this.events.onEnded()
      return
    } else if (Date.now() - track.startedAt > START_TIMEOUT_MS) {
      this.track = null
      this.events.onChange()
      this.events.onError(new NcmError('歌曲没有开始播放。', false))
      return
    }
    this.schedulePoll()
  }
}
