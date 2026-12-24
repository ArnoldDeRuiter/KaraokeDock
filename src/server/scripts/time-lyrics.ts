// Gives songs that are already in Nightingale the line timing that new song requests get.
// Usage: tsx scripts/time-lyrics.ts [part of the title or artist]
import { Nightingale } from '../src/wishes/clients.js';
import { getWishesConfig } from '../src/wishes/config.js';

const config = getWishesConfig();
if (!config) throw new Error('Song requests are not configured');
const nightingale = new Nightingale(config);
for (const song of await nightingale.songs(process.argv[2] ?? '')) {
  if (!song.is_analyzed) continue;
  const timed = await nightingale.timeLyrics(song.file_hash);
  console.log(`${timed ? 'timing' : 'unchanged'}: ${song.artist} - ${song.title}`);
}
process.exit(0);
