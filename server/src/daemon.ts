// ncm-cli plays through a background process of its own, which keeps each
// song's play link for as long as it runs. Links expire, so a song that was
// played a while ago can refuse to start. No ncm-cli command restarts that
// process, so this ends it; the next `play` starts a fresh one.

import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { quitMpv } from './mpv.js'

const PID_FILE =
  process.env.ZENDIA_NCM_PID_FILE?.trim() ||
  path.join(os.homedir(), '.config', 'ncm-cli', 'daemon.pid')

function readPid(): number | null {
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

/** Empty if there is no such process or it cannot be read. */
function commandLine(pid: number): Promise<string> {
  const [command, args] =
    process.platform === 'win32'
      ? [
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
          ],
        ]
      : ['ps', ['-p', String(pid), '-o', 'command=']]
  return new Promise((resolve) =>
    execFile(command, args, { timeout: 10_000, windowsHide: true }, (err, out) =>
      resolve(err ? '' : out),
    ),
  )
}

export async function restartNcmPlayer(): Promise<void> {
  // mpv first: a daemon ended on its own leaves its mpv behind, and then two of
  // them answer on one pipe.
  await quitMpv()
  const pid = readPid()
  // The pid file can outlive its process: do not end whoever has the number now.
  if (!pid || !(await commandLine(pid)).includes('ncm-cli')) return
  try {
    process.kill(pid)
  } catch {
    // Already gone.
  }
}
