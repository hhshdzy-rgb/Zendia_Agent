import { useLayoutEffect, useRef } from 'react'
import ReplayButton from './ReplayButton'
import SongCard from './SongCard'
import { formatMessageClock } from '../lib/format'
import { GLIDE, motionAllowed } from '../lib/motion'
import type { Message } from '../types'

// One thing the DJ said. The current one is large and held above the chat
// input; the rest are small. It is the same box either way, so it can shrink
// and grow in place (see Player.css).

type Props = {
  message: Message
  current: boolean
  speaking: boolean
  sessionStartedAt: number
  onReplay?: (m: Message) => void
}

// Longer lines are set smaller. A Chinese character is about twice as wide as
// a Latin one.
function lengthOf(text: string): 'short' | 'medium' | 'long' {
  let width = 0
  for (const char of text) width += char.charCodeAt(0) > 0x2e7f ? 1 : 0.5
  if (width <= 30) return 'short'
  return width <= 70 ? 'medium' : 'long'
}

export default function DjBubble({
  message,
  current,
  speaking,
  sessionStartedAt,
  onReplay,
}: Props) {
  const ref = useRef<HTMLElement>(null)
  const arrivedSpeaking = useRef(message.status === 'speaking')

  // A new line opens up from below, while the one before it shrinks.
  useLayoutEffect(() => {
    const box = ref.current
    if (!box || !arrivedSpeaking.current || !motionAllowed()) return
    const opening = box.animate(
      [
        { height: '0px', paddingBlock: '0px', opacity: 0 },
        { height: `${box.offsetHeight}px`, opacity: 1 },
      ],
      GLIDE,
    )
    return () => opening.cancel()
  }, [])

  const classes = [
    'bubble',
    `bubble-${lengthOf(message.text)}`,
    message.track && 'has-cover',
    current && 'is-current',
    speaking && 'is-speaking',
  ]

  return (
    <article ref={ref} className={classes.filter(Boolean).join(' ')}>
      <header className="message-meta">
        <span className="bubble-dot" aria-hidden="true" />
        <span className="message-author">{speaking ? '正在播报' : 'Zendia'}</span>
        <span className="message-dot">/</span>
        <span className="message-ts mono">
          {formatMessageClock(sessionStartedAt, message.ts)}
        </span>
        {message.audioUrl && onReplay && (
          <ReplayButton onClick={() => onReplay(message)} />
        )}
      </header>
      <div className="bubble-body">
        {message.track && <SongCard track={message.track} />}
        <p className="bubble-text">{message.text}</p>
      </div>
    </article>
  )
}
