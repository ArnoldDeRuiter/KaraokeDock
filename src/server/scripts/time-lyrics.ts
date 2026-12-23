// Gives songs that are already in Nightingale the lyric timing that new song requests get.
// Usage: tsx scripts/time-lyrics.ts [part of the title or artist]
import { setTimeout as sleep } from 'node:timers/promises';
import { Nightingale } from '../src/wishes/clients.js';
import { getWishesConfig } from '../src/wishes/config.js';

const config = getWishesConfig();
if (!config) throw new Error('Song requests are not configured');
const nightingale = new Nightingale(config);
const songs = (await nightingale.songs(process.argv[2] ?? '')).filter((song) => song.is_analyzed);
const timing = new Set<string>();
for (const song of songs) if (await nightingale.timeLyrics(song.file_hash)) timing.add(song.file_hash);
for (const { file_hash: hash, artist, title } of songs) {
  while (timing.has(hash)) {
    const state = await nightingale.analysis(hash);
    if (state && typeof state === 'object' && 'Failed' in state) break;
    if ((await nightingale.songs()).find((song) => song.file_hash === hash)?.is_analyzed) timing.delete(hash);
    else await sleep(5000);
  }
  const result = timing.has(hash) ? 'FAILED' : await nightingale.leadLyrics(hash) ? 'timed' : 'unchanged';
  console.log(`${result}: ${artist} - ${title}`);
}
process.exit(0);
