// Plays a DJ voice clip with its own mpv process, separate from the music, so
// the music can be turned down underneath it.

import { spawn } from 'node:child_process'

export type VoiceClip = {
  /** Resolves when the clip finishes or is stopped; false if mpv failed. */
  done: Promise<boolean>
  stop: () => void
}

export function playVoice(filePath: string, volume: number): VoiceClip {
  const child = spawn(
    process.env.ZENDIA_MPV?.trim() || 'mpv',
    [
      '--no-video',
      '--really-quiet',
      '--no-terminal',
      `--volume=${Math.round(Math.min(1, Math.max(0, volume)) * 100)}`,
      '--',
      filePath,
    ],
    { stdio: 'ignore' },
  )
  let stopped = false
  const done = new Promise<boolean>((resolve) => {
    child.once('error', (err) => {
      console.warn('[voice] mpv failed to start:', err.message)
      resolve(false)
    })
    child.once('exit', (code) => resolve(stopped || code === 0))
  })
  return {
    done,
    stop: () => {
      stopped = true
      child.kill()
    },
  }
}
