/* tsx server/src/scripts/ncmSmoke.ts ["search query"]
   Verifies ncm-cli can search with the current login. It does not play
   anything. Fix failures here before running the live loop. */

import { searchSong } from '../ncm.js'

const query = process.argv[2] ?? '月亮代表我的心 邓丽君'

console.log(`[ncm] searching: "${query}"`)
const t0 = Date.now()
const songs = await searchSong(query, 5)
console.log(`[ncm] ${songs.length} playable hits in ${Date.now() - t0}ms`)
for (const s of songs) {
  console.log(`  ${s.id}  ${s.name}  —  ${s.artists.join(', ')}  (${s.album})`)
}
if (songs.length === 0) {
  console.error('[ncm] no playable hits')
  process.exit(1)
}
console.log('\n[ncm] OK')
