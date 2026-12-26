import 'dotenv/config'

// Volcengine 豆包语音合成大模型 3.0, HTTP streaming. The reply is one JSON event
// per line; the MP3 arrives as base64 pieces in the "audio" events.
// https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming

export const VOLC_API_KEY = process.env.VOLC_TTS_API_KEY?.trim() || undefined
export const VOLC_VOICES = {
  zh: process.env.VOLC_TTS_VOICE?.trim() || 'multi_female_liuchangnv_v3_uranus_bigtts',
  en: process.env.VOLC_TTS_VOICE_EN?.trim() || 'multi_female_lisa_v3_uranus_bigtts',
}
// How to say it, in words the model follows. Without this the Chinese voice
// reads like an announcer.
export const VOLC_STYLES: { zh: string[]; en: string[] } = {
  zh: ['像跟朋友聊天那样说话，自然、放松、口语化，语速稍慢，该停顿就停顿，不要播音腔'],
  en: [],
}
export const VOLC_MODEL = 'doubao-seed-tts-3.0'
export const VOLC_KBPS = 160

const BASE_URL = 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech'
const TIMEOUT_MS = 30_000

type VolcEvent = {
  event?: string
  audio?: string
  error?: { code?: string; message?: string }
}

function parseEvent(line: string): VolcEvent | null {
  try {
    return JSON.parse(line) as VolcEvent
  } catch {
    return null
  }
}

function failure(status: number, detail: string): Error {
  return new Error(`Volcengine TTS HTTP ${status}: ${detail.slice(0, 200)}`)
}

/** Lines of a response body. A network chunk may hold half a line or several. */
async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of body) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = parts.pop() ?? ''
    yield* parts
  }
  yield rest + decoder.decode()
}

export async function synthesizeVolc(
  text: string,
  voice: string,
  instructions: string[] = [],
): Promise<Buffer> {
  const res = await fetch(`${BASE_URL}/${encodeURIComponent(voice)}/streaming`, {
    method: 'POST',
    headers: {
      'X-Api-Key': VOLC_API_KEY ?? '',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text,
      model_id: VOLC_MODEL,
      output_format: { format: 'mp3', sample_rate: 24000, bit_rate: VOLC_KBPS * 1000 },
      // Otherwise "[Remastered]" in a title is taken as an acting direction.
      enable_inline_tag: false,
      ...(instructions.length && { voice_settings: { instructions } }),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '')
    const error = parseEvent(body.trim())?.error
    throw failure(res.status, error ? `${error.code}: ${error.message}` : body)
  }

  const audio: Buffer[] = []
  for await (const line of lines(res.body)) {
    const event = parseEvent(line)
    if (event?.event === 'error') {
      throw failure(res.status, `${event.error?.code}: ${event.error?.message}`)
    }
    if (event?.event === 'audio' && event.audio) audio.push(Buffer.from(event.audio, 'base64'))
    if (event?.event === 'final') {
      if (!audio.length) break
      return Buffer.concat(audio)
    }
  }
  // Never cache half a sentence.
  throw failure(res.status, 'the audio stream ended early')
}
