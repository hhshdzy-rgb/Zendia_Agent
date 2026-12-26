import 'dotenv/config'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encode } from '@msgpack/msgpack'
import type { Language, WordTiming } from './types.js'
import {
  VOLC_API_KEY,
  VOLC_KBPS,
  VOLC_MODEL,
  VOLC_STYLES,
  VOLC_VOICES,
  synthesizeVolc,
} from './tts-volc.js'

// TTS pipeline — Volcengine or Fish Audio, plus an on-disk cache.
// Volcengine is used when VOLC_TTS_API_KEY is set, Fish Audio otherwise.
// Same text + voice + model + style always hits the cache, so repeats are free and fast.
// The architecture施工图 names this layer cache/tts/<hash>.mp3 → /tts/<hash>;
// commit 2 will wire the static-serve side.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(__dirname, '..')
const CACHE_DIR = path.join(SERVER_ROOT, 'cache', 'tts')

const FISH_API_KEY = process.env.FISH_API_KEY?.trim() || undefined
const FISH_API_URL = 'https://api.fish.audio/v1/tts'
const FISH_KBPS = 128
// Fish Audio settings, one voice and model per language. English takes the
// _EN values and falls back to the plain ones.
const env = (name: string) => process.env[name]?.trim() || undefined
const FISH_VOICES = {
  zh: env('FISH_VOICE_ID') ?? '',
  en: env('FISH_VOICE_ID_EN') ?? env('FISH_VOICE_ID') ?? '',
}
const FISH_MODELS = {
  zh: env('FISH_MODEL') ?? 'speech-1.6',
  en: env('FISH_MODEL_EN') ?? env('FISH_MODEL') ?? 'speech-1.6',
}

if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true })

let warnedNoKey = false
function ensureKeyWarning() {
  if (!VOLC_API_KEY && !FISH_API_KEY && !warnedNoKey) {
    warnedNoKey = true
    console.warn(
      '[tts] neither VOLC_TTS_API_KEY nor FISH_API_KEY is set — TTS synthesis will be ' +
        'skipped (DJ stays mute). See server/.env.example for setup.',
    )
  }
}

function hashKey(text: string, voice: string, model: string): string {
  return crypto
    .createHash('sha256')
    .update(`${model}|${voice}|${text}`)
    .digest('hex')
    .slice(0, 16)
}

export type SynthResult = {
  url: string // public path the frontend fetches: /tts/<hash>.mp3
  absPath: string // server-side absolute path
  bytes: number
  kbps: number // constant bit rate, so size gives the playing length
  cached: boolean
  durationMs: number
  wordTimings?: WordTiming[]
}

/** File behind a `/tts/<hash>.mp3` message URL, or null if there is none. */
export function cachedClipPath(url: string): string | null {
  const name = /^\/tts\/([0-9a-f]{16}\.mp3)$/.exec(url)?.[1]
  if (!name) return null
  const file = path.join(CACHE_DIR, name)
  return existsSync(file) ? file : null
}

async function synthesizeFish(text: string, voice: string, model: string): Promise<Buffer> {
  const body: Record<string, unknown> = {
    text,
    format: 'mp3',
    mp3_bitrate: FISH_KBPS,
    normalize: true,
    latency: 'normal',
  }
  if (voice) body.reference_id = voice

  const res = await fetch(FISH_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${FISH_API_KEY}`,
      'Content-Type': 'application/msgpack',
      model,
    },
    body: encode(body),
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Fish Audio HTTP ${res.status}: ${errBody.slice(0, 200)}`)
  }

  return Buffer.from(await res.arrayBuffer())
}

export async function synthesize(text: string, language: Language): Promise<SynthResult | null> {
  ensureKeyWarning()
  if (!VOLC_API_KEY && !FISH_API_KEY) return null
  if (!text.trim()) return null

  const style = VOLC_STYLES[language]
  const provider = VOLC_API_KEY
    ? {
        voice: VOLC_VOICES[language],
        // Part of the cache key, so that a new style means new audio.
        model: [VOLC_MODEL, ...style].join('|'),
        kbps: VOLC_KBPS,
        run: (t: string, v: string) => synthesizeVolc(t, v, style),
      }
    : { voice: FISH_VOICES[language], model: FISH_MODELS[language], kbps: FISH_KBPS, run: synthesizeFish }
  const { kbps } = provider
  const hash = hashKey(text, provider.voice, provider.model)
  const filename = `${hash}.mp3`
  const absPath = path.join(CACHE_DIR, filename)
  const url = `/tts/${filename}`

  if (existsSync(absPath)) {
    return { url, absPath, kbps, bytes: statSync(absPath).size, cached: true, durationMs: 0 }
  }

  const start = Date.now()
  const buf = await provider.run(text, provider.voice, provider.model)
  writeFileSync(absPath, buf)

  return {
    url,
    absPath,
    kbps,
    bytes: buf.length,
    cached: false,
    durationMs: Date.now() - start,
  }
}
