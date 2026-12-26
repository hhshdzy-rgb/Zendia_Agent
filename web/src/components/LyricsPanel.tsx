import { useEffect, useRef, useState } from 'react'
import type { Lyrics } from '../types'

type Props = {
  /** Undefined while loading, or before anything has played. */
  lyrics?: Lyrics
  hasSong: boolean
  /** Seconds into the song. */
  position: number
  /** On narrow windows the panel is hidden until asked for. */
  shown: boolean
}

// How long the list stays where the listener scrolled it.
const HOLD_MS = 4000
// Light a line slightly early so it is in place when it is sung.
const LEAD_SEC = 0.2

// Give this a `key` per song so that scrolling state does not carry over.
export default function LyricsPanel({ lyrics, hasSong, position, shown }: Props) {
  const listRef = useRef<HTMLDivElement>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [held, setHeld] = useState(false)

  const lines = lyrics?.status === 'ok' ? lyrics.lines : []
  const current = lines.findLastIndex((line) => line.t <= position + LEAD_SEC)

  const hold = () => {
    setHeld(true)
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = setTimeout(() => setHeld(false), HOLD_MS)
  }

  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current)
    },
    [],
  )

  // Keep the current line in the middle.
  useEffect(() => {
    const list = listRef.current
    if (!list || held) return
    const line = list.querySelector<HTMLElement>('[aria-current="true"]')
    const top = line ? line.offsetTop - (list.clientHeight - line.offsetHeight) / 2 : 0
    list.scrollTo({ top, behavior: 'smooth' })
  }, [current, held, lyrics, shown])

  const notice = !hasSong
    ? '歌词会显示在这里'
    : !lyrics
      ? '歌词加载中…'
      : lyrics.status === 'pure'
        ? '纯音乐'
        : lyrics.status === 'none'
          ? '暂无歌词'
          : null

  return (
    <section className="lyrics-pane" aria-label="Lyrics">
      {notice ? (
        <p className="lyrics-notice">{notice}</p>
      ) : (
        <div
          ref={listRef}
          className="lyrics-list"
          onWheel={hold}
          onTouchStart={hold}
          onPointerDown={hold}
        >
          {lines.map((line, i) => (
            <p
              key={`${line.t}-${i}`}
              className="lyric"
              aria-current={i === current ? 'true' : undefined}
            >
              {line.text}
              {line.tr && <span className="lyric-tr">{line.tr}</span>}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
