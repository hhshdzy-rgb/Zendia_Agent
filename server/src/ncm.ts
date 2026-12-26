// Thin wrapper over the official NetEase CLI (`ncm-cli`, npm package
// @music163/ncm-cli). The CLI owns login, playback (through mpv) and the
// mandatory play-data reporting; this module only runs its commands and
// reshapes the JSON it prints.

import 'dotenv/config'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { LyricLine, Lyrics } from './types.js'

const CLI_PARTS = ['node_modules', '@music163', 'ncm-cli', 'dist', 'index.js']
const COMMAND_TIMEOUT_MS = 20_000

export type NcmSong = {
  /** Encrypted song id (32 hex chars), used by every API command. */
  id: string
  /** Plain numeric id; `play` needs both. */
  originalId: number
  name: string
  artists: string[]
  album: string
  durationSec: number
  coverUrl?: string
}

/** A search result as listed, whether or not it can be played. */
export type CatalogSong = NcmSong & {
  playable: boolean
  /** 1 original, 2 cover, 0 or absent unknown. */
  originCoverType?: number
}

export type NcmPlaylist = {
  id: string
  name: string
}

export type NcmPlaybackState = {
  status: string
  position: number
  duration: number
}

/** `fatal` errors need the user to act, so retrying them is pointless. */
export class NcmError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message)
    this.name = 'NcmError'
  }
}

export function isSongId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9A-Fa-f]{32}$/.test(value)
}

function findCli(): string {
  const override = process.env.NCM_CLI_PATH?.trim()
  const nodeDir = path.dirname(process.execPath)
  const candidates = override
    ? [override]
    : [
        // npm's global prefix: %APPDATA%\npm on Windows, ../lib elsewhere.
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', ...CLI_PARTS)] : []),
        path.join(nodeDir, ...CLI_PARTS),
        path.join(nodeDir, '..', 'lib', ...CLI_PARTS),
      ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) {
    throw new NcmError(
      '找不到 ncm-cli。请运行 npm install -g @music163/ncm-cli，或在 server/.env 设置 NCM_CLI_PATH。',
      true,
    )
  }
  return found
}

function toError(detail: string): NcmError {
  if (/总量超限|次数超限|超出.*限/.test(detail)) {
    return new NcmError('网易云接口今天的调用次数用完了。', true)
  }
  if (/未登录|请先登录|需要登录|登录.*(失效|过期)/.test(detail)) {
    return new NcmError('ncm-cli 还没登录。请在终端运行 ncm-cli login。', true)
  }
  if (/未配置|请先配置|ncm-cli configure/.test(detail)) {
    return new NcmError('ncm-cli 还没配置密钥。请在终端运行 ncm-cli configure。', true)
  }
  return new NcmError(`ncm-cli 出错：${detail.slice(0, 200)}`, false)
}

// Arguments go to the CLI as an array with no shell in between. Search words
// come from the model and from listener chat, so they must never be parsed as
// part of a command line.
function runCli(args: string[]): Promise<Record<string, unknown>> {
  const cli = findCli()
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cli, ...args],
      { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        // `play` prints nothing on success.
        if (!error && !stdout.trim()) return resolve({})
        let json: Record<string, unknown> | undefined
        try {
          // Skip any notice the CLI prints ahead of the JSON.
          json = JSON.parse(stdout.slice(stdout.indexOf('{'))) as Record<string, unknown>
        } catch {
          json = undefined
        }
        const failed =
          !json || json.success === false || (typeof json.code === 'number' && json.code !== 200)
        if (error || failed) {
          const detail =
            (typeof json?.message === 'string' && json.message) ||
            stderr.trim() ||
            stdout.trim() ||
            error?.message ||
            'no output'
          return reject(toError(detail))
        }
        resolve(json!)
      },
    )
  })
}

type RawSong = {
  id?: string
  originalId?: number
  name?: string
  duration?: number
  artists?: Array<{ name?: string }>
  fullArtists?: Array<{ name?: string }>
  album?: { name?: string }
  visible?: boolean
  playFlag?: boolean
  coverImgUrl?: string
  originCoverType?: number
}

// NetEase also lists songs that cannot be played through this API.
function isPlayable(song: RawSong): boolean {
  return song.visible !== false && song.playFlag !== false
}

// The web page loads covers straight from NetEase's image servers: over HTTPS,
// scaled down (the originals run to megabytes), and from nowhere else.
function toCoverUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    const url = new URL(raw)
    if (!url.hostname.endsWith('.music.126.net')) return undefined
    url.protocol = 'https:'
    url.search = '?param=300y300'
    return url.href
  } catch {
    return undefined
  }
}

function toSongs(raw: unknown): NcmSong[] {
  if (!Array.isArray(raw)) return []
  return (raw as RawSong[]).flatMap((song) => {
    if (!isSongId(song.id) || !Number.isFinite(song.originalId) || !song.name) return []
    const artists = song.artists?.length ? song.artists : (song.fullArtists ?? [])
    return [
      {
        id: song.id,
        originalId: song.originalId!,
        name: song.name,
        artists: artists.map((a) => a.name ?? '').filter(Boolean),
        album: song.album?.name ?? '',
        durationSec: Math.round((song.duration ?? 0) / 1000),
        coverUrl: toCoverUrl(song.coverImgUrl),
      },
    ]
  })
}

// `--userInput` is a note NetEase asks callers to attach. It stays a fixed
// phrase so listener chat is never sent along.
export async function searchSong(keyword: string, limit = 5): Promise<NcmSong[]> {
  return toSongs((await searchRecords(keyword, limit)).filter(isPlayable))
}

export async function searchCatalog(keyword: string, limit = 20): Promise<CatalogSong[]> {
  return (await searchRecords(keyword, limit)).flatMap((raw) =>
    toSongs([raw]).map((song) => ({
      ...song,
      playable: isPlayable(raw),
      originCoverType: raw.originCoverType,
    })),
  )
}

async function searchRecords(keyword: string, limit: number): Promise<RawSong[]> {
  const res = await runCli([
    'search',
    'song',
    '--keyword',
    keyword.trim().slice(0, 100),
    '--limit',
    String(limit),
    '--userInput',
    '电台搜歌',
  ])
  const records = (res.data as { records?: unknown } | undefined)?.records
  return Array.isArray(records) ? (records as RawSong[]) : []
}

const LRC_STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g

// "[01:02.50]words" lines, possibly with several stamps on one line.
function parseLrc(raw: unknown): LyricLine[] {
  if (typeof raw !== 'string') return []
  return raw
    .split('\n')
    .flatMap((line) => {
      const stamps = [...line.matchAll(LRC_STAMP)]
      const text = line.replace(LRC_STAMP, '').trim()
      if (!text) return []
      return stamps.map((m) => ({ t: Number(m[1]) * 60 + Number(m[2]!.replace(':', '.')), text }))
    })
    .sort((a, b) => a.t - b.t)
}

export async function getLyrics(songId: string): Promise<Lyrics> {
  if (!isSongId(songId)) throw new Error('invalid song id')
  const res = await runCli(['song', 'lyric', '--songId', songId, '--userInput', '读取歌词'])
  const data = res.data as
    | { lyric?: unknown; transLyric?: unknown; pureMusic?: boolean | null }
    | undefined
  if (data?.pureMusic) return { songId, status: 'pure', lines: [] }
  // Translations carry the same time stamps as the lines they translate.
  const translated = new Map(
    parseLrc(data?.transLyric).map((l) => [Math.round(l.t * 100), l.text]),
  )
  const lines = parseLrc(data?.lyric).map((l) => {
    const tr = translated.get(Math.round(l.t * 100))
    return tr ? { ...l, tr } : l
  })
  return { songId, status: lines.length > 0 ? 'ok' : 'none', lines }
}

export async function setSongLiked(songId: string, liked: boolean): Promise<void> {
  if (!isSongId(songId)) throw new Error('invalid song id')
  await runCli(['song', liked ? 'like' : 'dislike', '--songId', songId, '--userInput', '红心歌曲'])
}

export async function getLikedPlaylist(): Promise<NcmPlaylist> {
  const res = await runCli(['user', 'favorite', '--userInput', '读取红心歌单'])
  const data = res.data as { id?: string; name?: string } | undefined
  if (!data?.id) throw new NcmError('读不到红心歌单。', false)
  return { id: data.id, name: data.name ?? '红心歌单' }
}

// Every song, playable or not: this is used to describe the listener's taste.
export async function getPlaylistSongs(playlistId: string): Promise<NcmSong[]> {
  const songs: NcmSong[] = []
  const PAGE = 100
  for (let offset = 0; offset < 2000; offset += PAGE) {
    const res = await runCli([
      'playlist',
      'tracks',
      '--playlistId',
      playlistId,
      '--limit',
      String(PAGE),
      '--offset',
      String(offset),
      '--userInput',
      '读取歌单歌曲',
    ])
    const page = Array.isArray(res.data) ? res.data : []
    songs.push(...toSongs(page))
    if (page.length < PAGE) break
  }
  return songs
}

export async function playSong(song: Pick<NcmSong, 'id' | 'originalId'>): Promise<void> {
  await runCli([
    'play',
    '--song',
    '--encrypted-id',
    song.id,
    '--original-id',
    String(song.originalId),
  ])
}

export async function pausePlayback(): Promise<void> {
  await runCli(['pause'])
}

export async function resumePlayback(): Promise<void> {
  await runCli(['resume'])
}

export async function stopPlayback(): Promise<void> {
  await runCli(['stop'])
}

export async function setPlaybackVolume(percent: number): Promise<void> {
  await runCli(['volume', String(Math.round(Math.min(100, Math.max(0, percent))))])
}

export async function getPlaybackState(): Promise<NcmPlaybackState> {
  const res = await runCli(['state'])
  const state = res.state as Partial<NcmPlaybackState> | undefined
  // A missing state must not read as "stopped", which would end the track.
  if (!state?.status) throw new NcmError('ncm-cli 没有返回播放状态。', false)
  return {
    status: state.status,
    position: state?.position ?? 0,
    duration: state?.duration ?? 0,
  }
}
