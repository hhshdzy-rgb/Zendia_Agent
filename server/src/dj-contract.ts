// Shared {say, play, reason, segue} contract for every Claude-driven DJ turn.
// Kept in one place so the live runtime and smoke scripts validate the same
// JSON shape.

import type { Language } from './types.js'

export type DjReply = {
  say: string
  play: string[]
  reason: string
  segue: string
}

export function parseDjReply(text: string): DjReply | null {
  let body = text.trim()
  if (body.startsWith('```')) {
    body = body
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/, '')
      .trim()
  }

  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    // After a web search the model sometimes adds a sentence around the object.
    try {
      value = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1))
    } catch {
      return null
    }
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (typeof v.say !== 'string' || !v.say.trim()) return null
  if (!Array.isArray(v.play)) return null
  if (typeof v.reason !== 'string') return null
  if (typeof v.segue !== 'string') return null

  const play = (v.play as unknown[]).filter((x): x is string => typeof x === 'string')
  return { say: v.say, play, reason: v.reason, segue: v.segue }
}

const SPEECH = {
  zh: {
    rule: 'Language: say is in Chinese (Mandarin, simplified characters), whatever language the song or the listener uses. Keep names written in the Latin alphabet as they are. Give a Japanese or Korean title its usual Chinese name; if it has none, quote the original title and write no other Japanese or Korean.',
    introLength: '130 to 170 Chinese characters',
    segmentLength: '40 to 70 Chinese characters',
    replyLength: '40 Chinese characters',
    replyExample: '好，这就来。听完告诉我是不是你要的感觉。',
    segmentExample: '夜深了，这首歌走得很慢，吉他贴得很近，让旋律自己往前靠。就让它把房间打开一点。',
  },
  en: {
    rule: 'Language: say is in English, whatever language the song or the listener uses. Translate or transliterate other names and titles (pinyin or romaji), so that no Chinese, Japanese or Korean characters are read aloud.',
    introLength: '80 to 100 English words',
    segmentLength: '30 to 50 English words',
    replyLength: '25 English words',
    replyExample: 'Coming right up. Tell me how this one sits with you.',
    segmentExample: 'This one moves like a slow breath after a long day. The guitar stays close and lets the melody do the leaning. Let it open the room a little.',
  },
} as const

export function buildDjDirective(
  opts: {
    nowPlaying?: { title: string; artist: string }
    mode?: 'intro' | 'mid-song' | 'reply' | 'pick' | 'lineup' | 'announce' | 'auto'
    /** The language to speak; Chinese unless said otherwise. */
    language?: Language
    /**
     * Required when mode = 'reply'; the listener's message to address. With
     * 'announce', the request that brought this track on.
     */
    userMessage?: string
    /** Required when mode = 'announce': the track that is starting. */
    track?: { title: string; artist: string; album: string }
    /** Recently played tracks the model must NOT pick again. Newest first. */
    recentlyPlayed?: string[]
  } = {},
): string {
  const lines: string[] = ['Generate the next DJ segment.']
  const mode = opts.mode ?? 'auto'
  const speech = SPEECH[opts.language ?? 'zh']

  if (mode === 'announce') {
    // The track is described in its own section below.
  } else if (opts.nowPlaying) {
    lines.push(
      '',
      `Currently playing: "${opts.nowPlaying.title}" by ${opts.nowPlaying.artist}.`,
    )
  } else {
    lines.push(
      '',
      'No song is playing yet. This is the first turn of the session, so pick something to start with.',
    )
  }

  if (opts.recentlyPlayed && opts.recentlyPlayed.length > 0) {
    lines.push(
      '',
      'RECENTLY PLAYED — DO NOT REPEAT (newest first):',
      ...opts.recentlyPlayed.map((s) => `  - ${s}`),
      '',
      'Hard rules:',
      '- Do NOT pick any title in the list above.',
      '- Do NOT pick the same artist back-to-back; leave at least 3 turns between same-artist picks.',
      '- Reach for deeper cuts, album tracks, B-sides, live versions, collaborations — not the artist\'s 3 most-canonical hits over and over.',
    )
  }

  if (mode === 'announce') {
    const { title, artist, album } = opts.track ?? { title: '', artist: '', album: '' }
    lines.push(
      '',
      `Introduce this exact track, which is starting now: "${title}" by ${artist}${album ? `, from the album "${album}"` : ''}.`,
      '',
      'If you can search the web, search first: the artist, this work, the album, and how it came to be made. Prefer the official pages of the artist or label, encyclopedias and established media.',
      `say is a spoken introduction of ${speech.introLength}: who the artist is, the work, what the album is, and the story behind making it.`,
      'State only what your sources support, or what you are certain of. Leave out anything you cannot confirm; never invent a year, a story or a quote. If you find nothing, give the title, the artist and how it sounds, and be shorter.',
      'Describe this version. If it is a cover, a live take, a remix or an upload of unclear origin, say so and do not give it the original artist\'s story. If the album is a compilation or a TV show, use only what concerns this song.',
      'It is read aloud: no links, no source names in brackets, no markdown, no lists.',
      'play must be [].',
    )
    if (opts.userMessage) {
      lines.push('', `The listener asked for it: "${opts.userMessage}". Open by answering them in half a sentence.`)
    }
  } else if (mode === 'reply') {
    // Reply turns get their own structure — the listener interrupted, so
    // drop the radio-segment template and respond directly to them.
    lines.push(
      '',
      `THE LISTENER JUST SAID: "${opts.userMessage ?? ''}"`,
      '',
      `Reply directly to them. ONE acknowledging line + one short follow-up. Maximum ${speech.replyLength} in total. No "great question" / "thanks for sharing" / "love that vibe" — speak like a friend they texted, not like a call-in show.`,
      '',
      'If they asked for a song or a vibe, put a search query in play[] and the next track will swap immediately. If they just made a comment, leave play empty.',
      '',
      'Do not continue your previous monologue. Address THEM.',
    )
  } else if (mode === 'lineup') {
    // Offered on the start screen, then played in this order.
    lines.push(
      '',
      'The station is about to open. Choose songs to offer the listener to start with, three of which will be heard one after another.',
      'Put 6 to 8 different songs, each by a different artist, in play[] as search queries, best first: the first three that can be played are offered, and many cannot.',
      'Set say to "ok". The introductions are written later.',
    )
  } else if (mode === 'pick') {
    // Only the choice of song; its introduction is written once it is found.
    lines.push(
      '',
      'Choose what to play next. Put 3 to 5 different songs in play[] as search queries, best first: the first one that can be played is used, and many cannot.',
      'Set say to "ok". The introduction is written later.',
    )
  } else {
    lines.push(
      '',
      `Produce a tight radio segment: ${speech.segmentLength}, 2-3 sentences.`,
      'Compact structure:',
      '1. Context: who, when, what scene, in one short clause.',
      '2. Feeling or theme: what the song carries.',
      '3. Hand-off: a clean exit back into the music.',
      'Do not repeat what your recent lines already said.',
    )

    if (mode === 'intro') {
      lines.push('', 'Intro mode: queue a new song in play[] and introduce it.')
    } else if (mode === 'mid-song') {
      lines.push('', 'Mid-song mode: leave play empty and deepen the current track.')
    } else {
      lines.push(
        '',
        'Choose intro mode, with a new song in play[], or mid-song mode, with play empty, based on the moment.',
      )
    }
  }

  lines.push(
    '',
    speech.rule,
    '',
    'Reply with only a single JSON object. Start with { and end with }.',
    'No prose, no markdown fences, and no quotes around the whole reply.',
    '',
    'Required keys: say (string), play (string[]), reason (string), segue (string, empty string if none).',
    '',
    mode === 'reply'
      ? `Valid reply-mode example:\n{"say":"${speech.replyExample}","play":["<song title> <artist>"],"reason":"The listener asked for it","segue":""}`
      : mode === 'pick' || mode === 'lineup'
        ? 'Valid example:\n{"say":"ok","play":["<song title> <artist>","<song title> <artist>","<song title> <artist>"],"reason":"Fits the hour and their taste.","segue":""}'
        : `Valid example:\n{"say":"${speech.segmentExample}","play":[],"reason":"Staying with the current track.","segue":""}`,
  )

  return lines.join('\n')
}
