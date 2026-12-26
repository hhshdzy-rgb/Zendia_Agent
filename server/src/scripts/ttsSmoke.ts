/* npm run tts:smoke --prefix server [-- "text to synthesize"]
   Verifies the TTS pipeline: synth + cache write + file readable.
   Open the printed absPath in any media player to confirm the audio is
   actually a recognizable voice. Subsequent runs of the same text hit
   the cache (returns instantly). */

import { synthesize } from '../tts.js'

const text =
  process.argv[2] ??
  'Welcome to Zendia, your private radio. Tonight, let us stay with this song for a while.'

// Chinese text gets the Chinese voice.
const language = /[\u3400-\u9fff]/.test(text) ? 'zh' : 'en'

console.log(`[tts] synthesizing (${language}): ${JSON.stringify(text)}`)

let result
try {
  result = await synthesize(text, language)
} catch (err) {
  console.error('[tts] FAILED:', (err as Error).message)
  process.exit(2)
}

if (!result) {
  console.error('[tts] no TTS key set — see server/.env.example')
  process.exit(1)
}

console.log(
  `[tts] done in ${result.durationMs}ms (${result.cached ? 'cache hit' : 'fresh synthesis'})`,
)
console.log(`[tts] absPath: ${result.absPath}`)
console.log(`[tts] url:     ${result.url}`)
console.log(`[tts] bytes:   ${result.bytes}`)
console.log('\n[tts] OK — open the absPath in a media player to verify audio quality.')
