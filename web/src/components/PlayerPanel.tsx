import { formatTime } from '../lib/format'
import type { Language, Song } from '../types'

type Props = {
  song: Song
  /** Seconds into the song, estimated between server reports. */
  position: number
  paused: boolean
  liked: boolean
  /** 0..1 — the listener's setting, before any ducking under the DJ. */
  volume: number
  error?: string
  lyricsShown: boolean
  /** The language the DJ speaks. */
  language: Language
  onToggleLanguage: () => void
  onTogglePlay: () => void
  onSkip: () => void
  onToggleLike: () => void
  onDislike: () => void
  onVolumeChange: (v: number) => void
  onToggleLyrics: () => void
}

export default function PlayerPanel({
  song,
  position,
  paused,
  liked,
  volume,
  error,
  lyricsShown,
  language,
  onToggleLanguage,
  onTogglePlay,
  onSkip,
  onToggleLike,
  onDislike,
  onVolumeChange,
  onToggleLyrics,
}: Props) {
  // The placeholder shown before the first pick has no id.
  const hasSong = song.id !== undefined
  const pct = song.durationSec > 0 ? Math.min(100, (position / song.durationSec) * 100) : 0

  return (
    <section className="player-panel" aria-label="Player">
      {error && (
        <div className="player-error" role="alert">
          {error}
        </div>
      )}
      <div className="track">
        <h2 className="track-title">{hasSong ? song.title : '还没开始播放'}</h2>
        <div className="track-sub">
          {hasSong ? [song.artist, song.album].filter(Boolean).join(' · ') : '点播放开始'}
        </div>
      </div>
      <div className="track-bar">
        <div className="track-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="track-times pixel">
        <span>{formatTime(position)}</span>
        <span>{formatTime(song.durationSec)}</span>
      </div>
      <div className="controls">
        <button
          type="button"
          className={`ctl ${liked ? 'is-liked' : ''}`}
          aria-label={liked ? 'Unlike' : 'Like song'}
          aria-pressed={liked}
          title="Like"
          disabled={!hasSong}
          onClick={onToggleLike}
        >
          <HeartIcon filled={liked} />
        </button>
        <button
          type="button"
          className="ctl ctl-toggle"
          aria-label={paused ? 'Play' : 'Pause'}
          onClick={onTogglePlay}
        >
          {paused ? <PlayIcon /> : <PauseIcon />}
        </button>
        <button
          type="button"
          className="ctl"
          aria-label="Skip song"
          title="Skip song"
          onClick={onSkip}
        >
          <SkipIcon />
        </button>
        <button
          type="button"
          className="ctl"
          aria-label="Not for me"
          title="Not for me — skip + remember"
          disabled={!hasSong}
          onClick={onDislike}
        >
          <XIcon />
        </button>
        <div className="volume" title={`Volume ${Math.round(volume * 100)}%`}>
          <SpeakerIcon muted={volume === 0} />
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
            className="volume-range"
            aria-label="Volume"
          />
        </div>
        <button
          type="button"
          className="ctl lang-toggle"
          aria-label={language === 'zh' ? 'DJ 说中文，点击换成英文' : 'DJ 说英文，点击换成中文'}
          title={language === 'zh' ? 'DJ 说中文，点击换成英文' : 'DJ 说英文，点击换成中文'}
          onClick={onToggleLanguage}
        >
          <span className={language === 'zh' ? 'is-on' : ''}>中</span>/
          <span className={language === 'en' ? 'is-on' : ''}>EN</span>
        </button>
        <button
          type="button"
          className="ctl lyrics-toggle"
          aria-label="Lyrics"
          aria-pressed={lyricsShown}
          title="歌词"
          onClick={onToggleLyrics}
        >
          词
        </button>
      </div>
    </section>
  )
}

const ICON = { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true } as const

function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      {...ICON}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
    </svg>
  )
}

function XIcon() {
  return (
    <svg {...ICON} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M6 6l12 12M6 18L18 6" />
    </svg>
  )
}

function PlayIcon() {
  return (
    <svg {...ICON} fill="currentColor">
      <path d="M7 4.5v15l13-7.5z" />
    </svg>
  )
}

function PauseIcon() {
  return (
    <svg {...ICON} fill="currentColor">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  )
}

function SkipIcon() {
  return (
    <svg {...ICON} fill="currentColor">
      <path d="M5 5.4v13.2L15.2 12z" />
      <rect x="17" y="5" width="2.2" height="14" rx="0.8" />
    </svg>
  )
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg {...ICON} width={14} height={14} fill="currentColor">
      <path d="M3 9v6h4l5 4V5L7 9H3z" />
      {muted && (
        <path
          d="M16 9l5 5m0-5l-5 5"
          stroke="currentColor"
          strokeWidth="1.6"
          fill="none"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}
