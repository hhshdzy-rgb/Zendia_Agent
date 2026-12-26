import { useState } from 'react'
import type { Picks } from '../types'

// The start screen: songs to choose from before anything has played.

type Props = {
  /** Undefined until the server has said anything about them. */
  picks: Picks | undefined
  onPick: (id: string) => void
}

export default function StartPicks({ picks, onPick }: Props) {
  if (picks?.status === 'none') {
    return (
      <div className="start-picks">
        <p className="start-hint">暂时挑不到能放的歌，按播放键再试。</p>
      </div>
    )
  }

  const loading = picks?.status !== 'ready'

  return (
    <div className="start-picks">
      <p className="start-title">先听哪首？</p>
      <p className="start-hint">
        {loading ? '正在按你的口味挑歌…' : '按你的口味和现在的时间、天气挑的'}
      </p>
      <div className="start-list">
        {loading
          ? [0, 1, 2].map((i) => (
              <div key={i} className="pick is-loading" aria-hidden="true">
                <div className="pick-cover" />
                <div className="pick-line" />
                <div className="pick-line pick-line-short" />
              </div>
            ))
          : picks.songs.map((song) => (
              <button
                key={song.id}
                type="button"
                className="pick"
                onClick={() => onPick(song.id)}
                title={`${song.title} - ${song.artist}`}
              >
                <Cover url={song.coverUrl} />
                <span className="pick-title">{song.title}</span>
                <span className="pick-artist">{song.artist}</span>
              </button>
            ))}
      </div>
    </div>
  )
}

function Cover({ url }: { url?: string }) {
  const [broken, setBroken] = useState(false)

  return (
    <span className="pick-cover">
      {url && !broken ? (
        <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        <span aria-hidden="true">♪</span>
      )}
      <span className="pick-play" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
          <path d="M7 4.5v15l13-7.5z" />
        </svg>
      </span>
    </span>
  )
}
