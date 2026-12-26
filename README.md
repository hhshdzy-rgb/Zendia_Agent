<p align="center">
  <img src="./docs/logo.svg" alt="Zendia logo — tangerine Z" width="80" height="80">
</p>

# Zendia

> English · [中文](./README.zh.md)

<p align="center">
  <img src="./docs/screenshots/player.png" alt="Zendia: lyrics and player on the left, the conversation with the DJ on the right, with the line being spoken shown large beside its cover" width="800">
</p>

<p align="center"><sub>The songs, artists, lyrics and covers in the screenshot are made-up demo data.</sub></p>

A personal AI radio station. A DJ picks songs from what you like, the hour, the
weather and how you reacted before, says a few words about each, and plays it.

## What it does

- **Three songs to start with** — open the page and pick one.
- **Spoken introductions** — a line at the start of each song (singer, work,
  album, background), in Chinese or English, switched with the 中/EN button.
- **Chat and requests** — just type.
- **Learns from listening** — it records the time of day and weather each song
  played in, and whether you heard it out or skipped it at once.
- **Old and new in turn** — once the records hold songs you liked, one is
  replayed, then a new one is picked.
- **Heart and dislike** — ♥ also hearts the song on NetEase; ✕ skips it and the
  DJ will not pick it again.
- **Lyrics, up next, weather** — on the page; you can choose the city.

The page's own buttons and labels are in Chinese.

## A limit to know first

Zendia plays through the NetEase Cloud Music open platform, and **that interface
can play fewer songs than the official NetEase app**. A song you can play in the
app, even as a paying member, may not play here. The DJ passes over songs that
cannot be played.

## Install

You need:

1. [Node.js](https://nodejs.org)
2. [mpv](https://mpv.io) on your `PATH`
   (`winget install shinchiro.mpv`, or `brew install mpv`)
3. The official NetEase command line tool: `npm install -g @music163/ncm-cli`.
   Get an app id and private key from the NetEase open platform, enter them with
   `ncm-cli configure`, then run `ncm-cli login`
4. A language model: the local `claude` CLI, or any OpenAI-compatible API (see `server/.env.example`)

Then:

```bash
npm run install:all
cp server/.env.example server/.env   # fill in as its comments describe
npm run build
npm start                            # open http://localhost:8910
```

Optional: `cd server && npm run ncm:likes` copies your NetEase liked songs for
the DJ to read.

After pulling new code, run `npm run install:all` and `npm run build` again and
restart the server; refresh twice if the page still looks old.

## Using it

The server listens on `127.0.0.1` only: the page controls this computer's
speakers, so other devices cannot reach it. Music and the DJ voice play on this
computer. Closing the page does not stop the music; stopping the server does.

Opening the page makes one model call and a few searches to prepare the three
opening songs, even if you press nothing. Only the one you pick is played (play
takes the first); if you ask for a song instead, all three are dropped.

## Errors

| Code | Meaning |
|---|---|
| 600 | Not licensed, or cannot be played |
| 601 | Network error (the model or the search could not be reached) |

## How songs are picked

The model chooses the songs. It goes by:

- the DJ persona (`server/prompts/dj-persona.md`, yours to edit)
- the `.md` / `.json` files in `server/user/`: your synced likes, songs you
  hearted or disliked here, and any notes on your taste you write yourself
- the time and weather, the last few messages, recently played songs
- the listening records: under a similar hour and weather, which songs you heard
  out and which you skipped within seconds

The app then searches NetEase for what the model named, and plays it only if the
title and singer match, it can be played, it is not disliked and it was not just
on. There are no built-in rules such as "slow songs when it rains"; that comes
from your own records.

With too few records (under 5 songs for some conditions) it widens to the same
time of day, then to everything. "Liked" means hearted, heard to the end, or
chosen by you; skipped within 30 seconds counts as not wanted.

> Note: in `server/user/` only those three generated files are ignored by git.
> Notes you add yourself are tracked, so check before pushing.

## DJ voice

Volcengine or Fish Audio; if both are set, Volcengine is used. With neither,
Zendia still runs and the DJ is text only.

- **Volcengine**: console.volcengine.com/speech → API Key, set
  `VOLC_TTS_API_KEY`.
- **Fish Audio**: pick a voice in the [fish.audio](https://fish.audio) Voice
  Library. Its page address looks like
  `https://fish.audio/m/<id>/...?version=<model>`; put `<id>` in `FISH_VOICE_ID`
  and `<model>` in `FISH_MODEL`.

A change of language applies from the next song; the line being spoken finishes.

## Weather and time

Weather comes from [Open-Meteo](https://open-meteo.com), with no API key, and is
refreshed every 10 minutes. The time is this computer's clock (choosing another
city changes the weather, not the time). The weather location is taken from, in
order:

1. The city chosen on the page (click the weather line)
2. `WEATHER_LAT` + `WEATHER_LON`
3. Your public IP (`ipapi.co`), to city level
4. If all fail, weather is left out

Behind a VPN the automatic guess may be another city; pick yours on the page.
Check it with `cd server && npm run weather:smoke`.

## Data and privacy

Listening records, the dislike list, the chosen city and the chat are kept in
`server/state.db` on your computer; hearted and disliked songs are also written
as text in `server/user/`. This leaves the computer:

| Sent to | What |
|---|---|
| The language model you configured | persona, the contents of `server/user/`, time and weather, recent chat and songs, a summary of the listening records |
| NetEase | searches, playback, hearts |
| The voice service | what the DJ is going to say |
| `ipapi.co` | your public IP (only with no chosen city and no coordinates) |
| Open-Meteo | coordinates, city names you search |

## Architecture

- **`server/`** — Node.js: Express API, WebSocket, SQLite, model adapters,
  NetEase search and playback, speech synthesis and its cache.
- **`web/`** — the Vite + React page used as the remote control.

```text
persona + your files + time and weather + records → model → { say, play[], reason, segue }
  → search NetEase and check the match
  → synthesize the DJ voice
  → play on this computer (ncm-cli + mpv)
  → push to the page over WebSocket
```
