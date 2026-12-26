// The card offered when a requested song cannot be played, written as A2UI
// (https://a2ui.org) messages: the server says what is on the card, the page
// draws it with its own components. Built here from search results, not by the
// model, so everything on it can be played.

import type { A2uiMessage, Language } from './types.js'

export const CATALOG_ID = 'zendia:catalog/v1'
const VERSION = 'v0.9'

type Offered = { id: string; name: string; artists: string[] }

export type CardStatus =
  | { kind: 'picked'; song: Offered }
  | { kind: 'typed'; text: string }
  | { kind: 'expired' }

const label = (song: Offered) =>
  song.artists.length > 0 ? `${song.name} · ${song.artists.join('、')}` : song.name

const WORDS = {
  zh: {
    title: (asked: string) => `${asked || '这首歌'}放不了，换一首？`,
    none: (asked: string) => `${asked || '这首歌'}放不了，想听哪首？`,
    other: '其他：输入歌名 + 歌手',
    submit: '点歌',
  },
  en: {
    title: () => "That one can't be played. Another?",
    none: () => "That one can't be played. What instead?",
    other: 'Other: song and singer',
    submit: 'Play',
  },
}

const components = (surfaceId: string, list: object[]): A2uiMessage => ({
  version: VERSION,
  updateComponents: { surfaceId, components: list },
})

export function buildCard(
  surfaceId: string,
  language: Language,
  asked: string,
  songs: Offered[],
): A2uiMessage[] {
  const words = WORDS[language]
  const picks = songs.map((_, n) => `pick-${n}`)
  return [
    { version: VERSION, createSurface: { surfaceId, catalogId: CATALOG_ID } },
    { version: VERSION, updateDataModel: { surfaceId, path: '/', value: { other: '' } } },
    components(surfaceId, [
      { id: 'root', component: 'Column', children: ['title', ...picks, 'other'] },
      { id: 'title', component: 'Text', text: songs.length ? words.title(asked) : words.none(asked) },
      ...songs.flatMap((song, n) => [
        {
          id: `pick-${n}`,
          component: 'Button',
          child: `pick-${n}-text`,
          action: { event: { name: 'pick_candidate', context: { songId: song.id } } },
        },
        { id: `pick-${n}-text`, component: 'Text', text: label(song) },
      ]),
      { id: 'other', component: 'Row', children: ['other-input', 'other-submit'] },
      { id: 'other-input', component: 'TextField', label: words.other, value: { path: '/other' } },
      {
        id: 'other-submit',
        component: 'Button',
        child: 'other-submit-text',
        action: { event: { name: 'request_song', context: { text: { path: '/other' } } } },
      },
      { id: 'other-submit-text', component: 'Text', text: words.submit },
    ]),
  ]
}

/** Takes the choices off a card and says what became of it. */
export function closeCard(
  surfaceId: string,
  language: Language,
  status: CardStatus,
): A2uiMessage[] {
  const zh = language === 'zh'
  const text =
    status.kind === 'picked'
      ? `${zh ? '已选：' : 'Picked: '}${label(status.song)}`
      : status.kind === 'typed'
        ? `${zh ? '已输入：' : 'You asked for: '}${status.text}`
        : zh
          ? '这张卡片已失效'
          : 'This card has expired'
  return [
    components(surfaceId, [
      { id: 'root', component: 'Column', children: ['title', 'status'] },
      { id: 'status', component: 'Text', text },
    ]),
  ]
}
