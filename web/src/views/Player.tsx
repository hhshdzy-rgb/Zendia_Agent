import { useEffect, useState } from 'react'
import Header from '../components/Header'
import WeatherStrip from '../components/WeatherStrip'
import OnAirBadge from '../components/OnAirBadge'
import LyricsPanel from '../components/LyricsPanel'
import PlayerPanel from '../components/PlayerPanel'
import MessageTimeline from '../components/MessageTimeline'
import ChatInput from '../components/ChatInput'
import StartPicks from '../components/StartPicks'
import StationFooter from '../components/StationFooter'
import { usePlayerStream } from '../hooks/usePlayerStream'
import { positionAt } from '../lib/position'
import { useHold } from '../lib/useHold'
import type { Message } from '../types'
import './Player.css'

/** How long a line stays large after it has been spoken. */
const SHRINK_AFTER_MS = 3000

// A remote control: music and DJ voice both play on the computer running the
// server. This view shows what it reports and sends it commands.
//
// Wide windows put lyrics and the player in a left column beside the chat;
// narrow ones keep the player along the bottom (see Player.css).

export default function Player() {
  const { state, send, connected } = usePlayerStream()
  // Liked song ids for this page load. Optimistic — updated locally on click,
  // persisted to NCM by the server. Reload clears this; sync from NCM
  // on connect is a future feature.
  const [likedSongIds, setLikedSongIds] = useState<Set<string>>(() => new Set())
  const [lyricsShown, setLyricsShown] = useState(false)
  const [now, setNow] = useState(() => performance.now())

  const { song, player, progressAt } = state
  const paused = !player.playing
  const position = positionAt(state, now)

  // Move the progress bar and lyrics between the server's reports.
  useEffect(() => {
    if (progressAt === undefined) return
    const timer = setInterval(() => setNow(performance.now()), 200)
    return () => clearInterval(timer)
  }, [progressAt])

  const togglePlay = () => send({ type: 'set_playing', playing: paused })

  const skipSong = () =>
    send({ type: 'skip_song', ...(song.id !== undefined && { id: song.id }) })

  const songId = song.id
  const isLiked = songId !== undefined && likedSongIds.has(songId)
  const toggleLike = () => {
    if (songId === undefined) return
    const nextLiked = !isLiked
    // Optimistic flip; server will persist via NCM. No rollback if NCM
    // fails — keep it simple, error logging happens server-side.
    setLikedSongIds((prev) => {
      const next = new Set(prev)
      if (nextLiked) next.add(songId)
      else next.delete(songId)
      return next
    })
    send({ type: 'like_song', songId, liked: nextLiked })
  }

  const dislikeCurrent = () => {
    if (songId === undefined) return
    send({ type: 'dislike_song', songId, title: song.title, artist: song.artist })
  }

  const sendChat = (text: string) => {
    setLyricsShown(false)
    send({ type: 'user_message', text, clientMsgId: crypto.randomUUID() })
  }

  // Nothing has played yet and the station is off.
  const notStarted = connected && paused && songId === undefined

  // The line shown large: the one being replayed or spoken, and for a moment
  // after it ends.
  const replayed = state.replay?.started
    ? state.messages.find((m) => m.id === state.replay?.id)
    : undefined
  const latest = state.messages.findLast((m) => m.type === 'dj_say' && m.text)
  const speakingId = replayed?.id ?? (latest?.status === 'speaking' ? latest.id : undefined)
  const heldId = useHold(speakingId, SHRINK_AFTER_MS)
  const currentId = notStarted ? undefined : heldId
  const replay = (message: Message) => send({ type: 'replay', id: message.id })

  return (
    <div className={`view-player ${lyricsShown ? 'is-lyrics' : ''}`}>
      <div className="side-head">
        <Header>
          <OnAirBadge speaking={state.speaking} thinking={state.thinking} />
        </Header>
        <div className="status-row">
          <WeatherStrip weather={state.weather} />
        </div>
        {songId !== undefined && state.nextSong && (
          <p className="next-up" title={state.nextSong.title ?? undefined}>
            <span className="next-up-label">下一首</span>
            <span className="next-up-title">{state.nextSong.title ?? '挑选中…'}</span>
          </p>
        )}
      </div>
      <LyricsPanel
        key={songId ?? 'none'}
        lyrics={state.lyrics}
        hasSong={songId !== undefined}
        position={position}
        shown={lyricsShown}
      />
      <PlayerPanel
        song={song}
        position={position}
        paused={paused}
        liked={isLiked}
        volume={player.volume}
        error={player.error}
        lyricsShown={lyricsShown}
        language={state.language}
        onToggleLanguage={() =>
          send({ type: 'set_language', language: state.language === 'zh' ? 'en' : 'zh' })
        }
        onTogglePlay={togglePlay}
        onSkip={skipSong}
        onToggleLike={toggleLike}
        onDislike={dislikeCurrent}
        onVolumeChange={(volume) => send({ type: 'set_volume', volume })}
        onToggleLyrics={() => setLyricsShown((shown) => !shown)}
      />
      <StationFooter connected={connected} />
      <div className={`chat ${!notStarted && state.messages.length > 0 ? 'has-history' : ''}`}>
        <MessageTimeline
          messages={state.messages}
          currentId={currentId}
          speaking={currentId !== undefined && currentId === speakingId}
          sessionStartedAt={state.sessionStartedAt}
          onReplay={replay}
          onAction={(action) => send({ type: 'a2ui_action', action })}
        >
          {notStarted && (
            <StartPicks picks={state.picks} onPick={(id) => send({ type: 'play_pick', id })} />
          )}
          {!paused && state.messages.length === 0 && (
            <p className="chat-waiting">DJ 正在准备…</p>
          )}
        </MessageTimeline>
        <ChatInput onSend={sendChat} />
      </div>
    </div>
  )
}
