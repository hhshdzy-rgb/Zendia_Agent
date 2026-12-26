// A direct line to the mpv that ncm-cli plays music with. Pause and volume take
// about a millisecond this way, against up to a second for a ncm-cli command.
// The pipe belongs to ncm-cli and is not a documented interface, so callers
// must cope with getting no answer.

import net from 'node:net'

const PIPE =
  process.env.ZENDIA_MPV_IPC?.trim() ||
  (process.platform === 'win32' ? '\\\\.\\pipe\\ncm-mpv' : '')
const TIMEOUT_MS = 500

type Reply = { request_id?: number; error?: string; data?: unknown }

/** Null if mpv could not be reached. */
function send(command: unknown[]): Promise<Reply | null> {
  if (!PIPE) return Promise.resolve(null)
  return new Promise((resolve) => {
    const socket = net.connect(PIPE)
    let rest = ''
    const finish = (reply: Reply | null) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(reply)
    }
    const timer = setTimeout(() => finish(null), TIMEOUT_MS)
    socket.setEncoding('utf8')
    socket.on('error', () => finish(null))
    socket.on('close', () => finish(null))
    socket.on('connect', () => socket.write(JSON.stringify({ command, request_id: 1 }) + '\n'))
    socket.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        // Events arrive on the same connection; only the answer carries our id.
        try {
          const reply = JSON.parse(line) as Reply
          if (reply.request_id === 1) finish(reply)
        } catch {
          // Not for us.
        }
      }
    })
  })
}

let last: Promise<unknown> = Promise.resolve()

// One at a time, so that calls arrive in the order made.
function request(command: unknown[]): Promise<Reply | null> {
  const result = last.then(() => send(command))
  last = result
  return result
}

/** Resolves false if mpv could not be reached. */
export async function setMpvProperty(
  name: 'pause' | 'volume',
  value: boolean | number,
): Promise<boolean> {
  return (await request(['set_property', name, value]))?.error === 'success'
}

/** True when mpv answers and has nothing loaded. */
export async function isMpvIdle(): Promise<boolean> {
  return (await request(['get_property', 'idle-active']))?.data === true
}

export async function quitMpv(): Promise<void> {
  await request(['quit'])
}
