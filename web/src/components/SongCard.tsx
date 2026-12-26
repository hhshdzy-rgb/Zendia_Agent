import { useState } from 'react'
import type { TrackCard } from '../types'

// Cover, title, artist and album of a song that just started.

export default function SongCard({ track }: { track: TrackCard }) {
  const [broken, setBroken] = useState(false)

  return (
    <figure className="song-card">
      {track.coverUrl && !broken ? (
        <img
          className="song-cover"
          src={track.coverUrl}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : (
        <div className="song-cover song-cover-empty" aria-hidden="true">
          ♪
        </div>
      )}
      <figcaption>
        <div className="song-title" title={track.title}>
          {track.title}
        </div>
        <div className="song-artist" title={track.artist}>
          {track.artist}
        </div>
        {track.album && (
          <div className="song-album" title={track.album}>
            {track.album}
          </div>
        )}
      </figcaption>
    </figure>
  )
}
