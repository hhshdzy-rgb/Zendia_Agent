<p align="center">
  <img src="./docs/logo.svg" alt="Zendia logo — tangerine Z" width="80" height="80">
</p>

# Zendia

> English · [中文](./README.zh.md)

<p align="center">
  <img src="./docs/screenshots/player.png" alt="Zendia player UI — late-night dark theme with retro LED clock, ON AIR badge, white Now Playing card, and chat-style DJ timeline" width="320">
</p>

Personal AI radio: understands listening habits, plans voice segments, and speaks
between songs like a lightweight DJ.

## Architecture

Zendia is split into two apps:

- `server/`: Node.js control plane, Express API, WebSocket stream, SQLite state,
  Claude subprocess adapter, NetEase music lookup, and Fish Audio TTS cache. It
  also plays the music and the DJ voice on the computer it runs on.
- `web/`: Vite + React PWA that acts as the remote control: now playing, live
  message timeline, play / skip / volume / like, and chat.

Runtime flow:

```text
context fragments -> Claude DJ contract -> { say, play[], reason, segue }
  -> persist message
  -> synthesize DJ voice
  -> search NetEase through ncm-cli
  -> play music (ncm-cli + mpv) and DJ voice (mpv) on this computer
  -> stream message/song events to PWA over WebSocket
```

## Music setup

Zendia plays music with the official NetEase command line tool, so it needs:

1. [mpv](https://mpv.io) on your `PATH`
   (`winget install shinchiro.mpv`, or `brew install mpv`).
2. `npm install -g @music163/ncm-cli`
3. An app id and private key from the NetEase open platform, entered with
   `ncm-cli configure`, then `ncm-cli login`.

Check it with `cd server && npm run ncm:smoke`. To give the DJ your liked songs
as taste context, run `npm run ncm:likes`.

## Development

Run backend and frontend in two terminals:

```bash
cd server
npm install
npm run dev
```

```bash
cd web
npm install
npm run dev
```

Defaults:

- Server: `http://localhost:8910`
- Web: `http://localhost:5173`
- WebSocket: `/stream`
- API snapshot: `/api/now`

If port `8910` is busy, start the server with `PORT=xxxx npm run dev` and keep
the Vite proxy setting aligned.

## Production (one process)

A single Node process serves both the PWA and the API/WS on one port. It listens
on `127.0.0.1` only: the page controls this computer's speakers, so other
devices cannot reach it.

```bash
npm run install:all
cp server/.env.example server/.env   # then fill in a voice key (see below)
npm run build                        # builds web → web/dist
npm start                            # open http://localhost:8910
```

Opening the page offers three songs, chosen from your taste, the hour and the
weather (one model call and a few searches, even if you never press anything).
Only the one you pick is played (play takes the first); the other two are
dropped, and so are all three if you ask for a song instead. Until something
plays, a refresh shows the same three. Closing the page does not stop the music;
stopping the server does. After pulling new code, run `npm run install:all` and
`npm run build`, then restart the server.

### Asking for a song

Type what you want. Name a singer and you get that singer's version (the studio
one unless you ask for live); give only a title and you get the original. The DJ
searches before speaking. If the version you asked for cannot be played,
nothing is swapped in: the current song carries on and a card in the chat offers
up to three songs that can be played (other recordings of it first, then other
songs by that singer) and a box to write your own; what you pick plays at once.
The card is described in [A2UI](https://a2ui.org) and drawn with
`@a2ui/react`. The notice on the page has a code:

| Code | Meaning |
|---|---|
| 600 | Not licensed, or cannot be played |
| 601 | Network error (the model or the search could not be reached) |

Using `ncm-cli` for something else while Zendia runs will take over its
playback.

## LLM provider

The DJ brain is pluggable. Pick the backend with `ZENDIA_LLM` in `server/.env`:

- `claude-cli` (default) — talks to the locally installed `claude` CLI.
  Best quality, but needs you to be able to run Claude Code on this machine.
- `openai` — any service that speaks the OpenAI `/chat/completions` shape.
  Good escape hatch when Claude isn't reachable: works with **DeepSeek**,
  **通义千问 (Qwen)**, **Moonshot (Kimi)**, **Ollama** (local), or OpenAI itself.

For the openai provider, also set `OPENAI_BASE_URL`, `OPENAI_API_KEY`,
`OPENAI_MODEL`. `server/.env.example` lists the common base URLs.

```bash
# example: DeepSeek
ZENDIA_LLM=openai
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_API_KEY=sk-...
OPENAI_MODEL=deepseek-chat
```

Smoke-test the selected provider end-to-end:

```bash
cd server && npm run llm:smoke
```

## Weather

The DJ context block includes a current-conditions line so Claude can
reference what's happening outside (e.g. "raining since lunch — let's keep
it mellow"). Powered by [Open-Meteo](https://open-meteo.com) — no API key,
free, global coverage. Cached for 10 minutes per process.

Coordinate resolution priority:

1. The city picked in the page (click the weather line), kept on this computer.
2. `WEATHER_LAT` + `WEATHER_LON` env vars.
3. Auto-detect via outbound IP geolocation (ipapi.co).
   City-level accuracy, no setup needed.
4. Skip — DJ just doesn't get a weather line.

So out of the box, weather works without any config. Override only if
auto-detect lands in the wrong city (VPN, ISP routing) or you want a
specific spot:

```bash
WEATHER_LAT=39.91
WEATHER_LON=116.40
WEATHER_PLACE=Beijing   # optional label for the prompt
```

Smoke test:

```bash
cd server && npm run weather:smoke
```

## Environment

Copy `server/.env.example` to `server/.env` and fill in local secrets:

- `ZENDIA_LLM`: which LLM backend to run (`claude-cli` default, or `openai`).
- `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`: only when
  `ZENDIA_LLM=openai`.
- `WEATHER_LAT` / `WEATHER_LON` / `WEATHER_PLACE`: optional Open-Meteo
  coordinates for the DJ weather line.
- `ZENDIA_WEB_SEARCH`: `1` / `0` to turn the web search behind song
  introductions on or off. By default it is on only for DeepSeek's own API.
- `NCM_CLI_PATH`: optional path to ncm-cli's `dist/index.js` if it is not found.
- `ZENDIA_MPV`: optional path to the mpv used for the DJ voice.
- `VOLC_TTS_API_KEY`: Volcengine TTS 3.0 key for the DJ voice. Used when set.
- `VOLC_TTS_VOICE` / `VOLC_TTS_VOICE_EN`: optional Volcengine 3.0 voice ids
  for Chinese and English. The DJ speaks either; switch with the 中/EN button
  in the player.
- `FISH_API_KEY`: the alternative voice, used when no Volcengine key is set.
- `FISH_VOICE_ID`: optional custom Fish Audio voice reference.
- `FISH_MODEL`: optional Fish Audio model id.

Do not commit `.env`. The file is gitignored because it contains account tokens.
