// Shared {say, play, reason, segue} contract for every Claude-driven DJ turn.
// Kept in one place so the live runtime and smoke scripts validate the same
// JSON shape.

import type { SongPick, SongRequest } from './song-request.js'
import type { Language } from './types.js'

export type DjReply = {
  say: string
  play: SongPick[]
  reason: string
  segue: string
  /** Replies only: a particular song the listener asked for. */
  want?: SongRequest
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

  const play = (v.play as unknown[]).map(parsePick).filter((x) => x !== null)
  if (play.length < v.play.length) {
    console.warn(`[dj] dropped play entries without a title and artist: ${JSON.stringify(v.play)}`)
  }
  const want = parseWant(v.want)
  return { say: v.say, play, reason: v.reason, segue: v.segue, ...(want && { want }) }
}

const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '')

// A title without a performer cannot be checked against search results.
function parsePick(value: unknown): SongPick | null {
  if (!value || typeof value !== 'object') return null
  const p = value as Record<string, unknown>
  const title = text(p.title)
  const artists = (Array.isArray(p.artists) ? p.artists : [p.artist]).map(text).filter(Boolean)
  return title && artists.length > 0 ? { title, artists } : null
}

function parseWant(value: unknown): SongRequest | null {
  if (!value || typeof value !== 'object') return null
  const w = value as Record<string, unknown>
  if (!text(w.title)) return null
  return {
    title: text(w.title),
    artist: text(w.artist),
    originalArtist: text(w.originalArtist),
    live: w.live === true,
  }
}

const SPEECH = {
  zh: {
    rule: 'Language: say is in Chinese (Mandarin, simplified characters), whatever language the song or the listener uses. Keep names written in the Latin alphabet as they are. Give a Japanese or Korean title its usual Chinese name; if it has none, quote the original title and write no other Japanese or Korean. It is heard, not read: talk the way you would to a friend, in short sentences and everyday words, with a natural 呢, 吧 or 啦 here and there. Avoid written-report phrasing such as 包办词曲, 收录于 or 缘分不浅.',
    introLength: '130 to 170 Chinese characters',
    segmentLength: '40 to 70 Chinese characters',
    replyLength: '40 Chinese characters',
    replyExample: '好嘞。听完跟我说说，是不是你要的那个感觉。',
    segmentExample: '这么晚了，听点慢的吧。你听这吉他，贴得特别近，旋律自己就往前走了。',
  },
  en: {
    rule: 'Language: say is in English, whatever language the song or the listener uses. Translate or transliterate other names and titles (pinyin or romaji), so that no Chinese, Japanese or Korean characters are read aloud.',
    introLength: '80 to 100 English words',
    segmentLength: '30 to 50 English words',
    replyLength: '25 English words',
    replyExample: 'Sure. Tell me how this one sits with you.',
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
      'If they asked for a particular song, add "want": {"title", "artist", "originalArtist", "live"} and leave play empty.',
      '- artist: the singer they named in THIS message, else "". Never fill it from your own knowledge or from earlier talk.',
      '- originalArtist: who first released the song, as far as you know, else "".',
      '- live: true only if they asked for a live version.',
      '- Write names as a Chinese music service lists them (周杰伦, not Jay Chou).',
      'Whether it can be played is not known yet, so do not promise it in say.',
      'If they asked for a mood or a vibe instead, put songs in play[], best first, and leave want out. The next track swaps immediately. If they just made a comment, leave play empty.',
      '',
      'Do not continue your previous monologue. Address THEM.',
    )
  } else if (mode === 'lineup') {
    // Offered on the start screen for the listener to choose one.
    lines.push(
      '',
      'The station is about to open. Choose songs to offer the listener to start with: three are shown and they take one.',
      'Put 6 to 8 different songs, each by a different artist, in play[], best first: the first three that can be played are offered, and many cannot.',
      'Set say to "ok". The introductions are written later.',
    )
  } else if (mode === 'pick') {
    // Only the choice of song; its introduction is written once it is found.
    lines.push(
      '',
      'Choose what to play next. Put 6 to 8 different songs in play[], best first: the first one that can be played is used, and many cannot.',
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

  if (mode !== 'announce' && mode !== 'mid-song') {
    lines.push(
      '',
      'Each item of play[] is {"title", "artists"}: the song title alone, and who performs the version you mean. A search result is played only if its title matches and it is by one of those names, so write names as a Chinese music service lists them (周杰伦, not Jay Chou), and add other spellings it might use (久石譲, 久石让).',
    )
  }

  const example = '{"title":"<song title>","artists":["<performer>"]}'

  lines.push(
    '',
    speech.rule,
    '',
    'Reply with only a single JSON object. Start with { and end with }.',
    'No prose, no markdown fences, and no quotes around the whole reply.',
    '',
    'Required keys: say (string), play (array of {title, artists}), reason (string), segue (string, empty string if none).',
    '',
    mode === 'reply'
      ? `Valid example for a particular song:\n{"say":"${speech.replyExample}","want":{"title":"<song title>","artist":"","originalArtist":"<singer>","live":false},"play":[],"reason":"The listener asked for it","segue":""}\n\nValid example for a mood:\n{"say":"${speech.replyExample}","play":[${example}],"reason":"Fits what they asked for","segue":""}`
      : mode === 'pick' || mode === 'lineup'
        ? `Valid example:\n{"say":"ok","play":[${example},${example},${example}],"reason":"Fits the hour and their taste.","segue":""}`
        : `Valid example:\n{"say":"${speech.segmentExample}","play":[],"reason":"Staying with the current track.","segue":""}`,
  )

  return lines.join('\n')
}
