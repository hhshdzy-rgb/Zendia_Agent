import { useEffect, useRef, type ReactNode } from 'react'
import ChoiceCard from './ChoiceCard'
import DjBubble from './DjBubble'
import GlideList from './GlideList'
import SongCard from './SongCard'
import { formatMessageClock } from '../lib/format'
import type { A2uiAction, Message } from '../types'

type Props = {
  messages: Message[]
  /** The DJ line shown large, and whether it is being spoken right now. */
  currentId?: string
  speaking: boolean
  /** Server's sessionStartedAt (epoch ms). Used to convert each message's
      session-relative ts into a wall-clock HH:MM stamp for display. */
  sessionStartedAt: number
  /** Re-play a DJ message's cached TTS audio. Only DJ messages with
      audioUrl render a Replay button. */
  onReplay?: (m: Message) => void
  /** Something pressed on a card. */
  onAction: (action: A2uiAction) => void
  /** Shown after the last message, e.g. the start button. */
  children?: ReactNode
}

// Closer to the bottom than this counts as "following the conversation".
const FOLLOW_PX = 80

export default function MessageTimeline({
  messages,
  currentId,
  speaking,
  sessionStartedAt,
  onReplay,
  onAction,
  children,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const lastTopRef = useRef(0)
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

  const followBottom = () => {
    const scroller = scrollRef.current
    if (scroller && followRef.current) scroller.scrollTop = scroller.scrollHeight
  }

  const handleScroll = () => {
    const s = scrollRef.current
    if (!s) return
    // Only scrolling up stops the following: content that grows by itself,
    // like a card drawing its parts, leaves the view short of the bottom too.
    if (s.scrollHeight - s.scrollTop - s.clientHeight < FOLLOW_PX) followRef.current = true
    else if (s.scrollTop < lastTopRef.current) followRef.current = false
    lastTopRef.current = s.scrollTop
  }

  return (
    <div ref={scrollRef} className="message-timeline" onScroll={handleScroll}>
      <GlideList listRef={listRef} currentId={currentId} onSettle={followBottom}>
        {messages.map((m) => {
          // A song that started without a DJ line to go with it.
          if (!m.text && m.track) return <SongCard key={m.id} track={m.track} />
          // Songs to choose from, when the one asked for cannot be played.
          if (m.type === 'choices') {
            return <ChoiceCard key={m.id} messages={m.a2ui ?? []} onAction={onAction} />
          }
          // Something that went wrong, with its code: not anyone speaking.
          if (m.type === 'system') {
            return (
              <p key={m.id} className="message-notice" role="status">
                {m.text}
              </p>
            )
          }

          if (m.type !== 'user_chat') {
            return (
              <DjBubble
                key={m.id}
                message={m}
                current={m.id === currentId}
                speaking={m.id === currentId && speaking}
                sessionStartedAt={sessionStartedAt}
                onReplay={onReplay}
              />
            )
          }

          return (
            <article key={m.id} className={`message message-${m.status} message-user-chat`}>
              <div className="message-content">
                <header className="message-meta">
                  <span className="message-author">你</span>
                  <span className="message-dot">/</span>
                  <span className="message-ts mono">
                    {formatMessageClock(sessionStartedAt, m.ts)}
                  </span>
                </header>
                <p className="message-body">{m.text}</p>
              </div>
            </article>
          )
        })}
        {children}
      </GlideList>
    </div>
  )
}
