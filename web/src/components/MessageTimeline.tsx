import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import SongCard from './SongCard'
import { formatMessageClock } from '../lib/format'
import type { Message } from '../types'

type Props = {
  messages: Message[]
  /** Server's sessionStartedAt (epoch ms). Used to convert each message's
      session-relative ts into a wall-clock HH:MM stamp for display. */
  sessionStartedAt: number
  /** Re-play a DJ message's cached TTS audio. Only DJ messages with
      audioUrl render a Replay button. */
  onReplay?: (m: Message) => void
  /** Shown after the last message, e.g. the start button. */
  children?: ReactNode
}

// Closer to the bottom than this counts as "following the conversation".
const FOLLOW_PX = 80

export default function MessageTimeline({
  messages,
  sessionStartedAt,
  onReplay,
  children,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const lastOwnId = messages.findLast((m) => m.type === 'user_chat')?.id

  // Stay at the bottom as messages arrive and grow, unless the listener has
  // scrolled up to read.
  useEffect(() => {
    const scroller = scrollRef.current
    const list = listRef.current
    if (!scroller || !list) return
    const observer = new ResizeObserver(() => {
      if (followRef.current) scroller.scrollTop = scroller.scrollHeight
    })
    observer.observe(scroller)
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  // Sending a message always brings you back down to it.
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    followRef.current = true
    scroller.scrollTop = scroller.scrollHeight
  }, [lastOwnId])

  const handleScroll = () => {
    const s = scrollRef.current
    if (s) followRef.current = s.scrollHeight - s.scrollTop - s.clientHeight < FOLLOW_PX
  }

  return (
    <div ref={scrollRef} className="message-timeline" onScroll={handleScroll}>
      <div ref={listRef} className="message-list">
        {messages.map((m) => {
          // A song that started without a DJ line to go with it.
          if (!m.text && m.track) return <SongCard key={m.id} track={m.track} />

          const isUser = m.type === 'user_chat'
          const author = isUser ? '你' : 'Zendia'
          const variantClass = isUser ? 'message-user-chat' : 'message-dj-say'

          return (
            <Fragment key={m.id}>
              <article className={`message message-${m.status} ${variantClass}`}>
                {!isUser && (
                  <div className="message-avatar" aria-hidden="true">
                    Z
                  </div>
                )}
                <div className="message-content">
                  <header className="message-meta">
                    <span className="message-author">{author}</span>
                    <span className="message-dot">/</span>
                    <span className="message-ts mono">
                      {formatMessageClock(sessionStartedAt, m.ts)}
                    </span>
                    {!isUser && m.audioUrl && onReplay && (
                      <button
                        type="button"
                        className="message-replay pixel"
                        onClick={() => onReplay(m)}
                        aria-label="Replay this message"
                        title="Replay"
                      >
                        <ReplayIcon />
                        REPLAY
                      </button>
                    )}
                  </header>
                  <p className="message-body">{m.text}</p>
                </div>
              </article>
              {m.track && <SongCard track={m.track} />}
            </Fragment>
          )
        })}
        {children}
      </div>
    </div>
  )
}

function ReplayIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M7 4.5v15l13-7.5z" />
    </svg>
  )
}
