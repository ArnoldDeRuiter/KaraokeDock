import path from 'node:path';
import { countWords, nameKey, words } from './match.js';

interface Hit { artist: string; title: string }

const OWNED_FIRST = 5;

/**
 * Songs from the music folder and songs from elsewhere in one list, every song once. Who types an artist or an album
 * looks through all of its songs, so the owned ones come first. Who types a title may well mean a song that is not
 * there yet, so those come after the best few. q is null when only titles count.
 */
export function orderHits<A extends Hit, B extends Hit>(q: string | null, owned: A[], online: B[]): (A | B)[] {
  const browsing = q !== null && owned.length > 0
    && (words(owned[0].artist).join(' ') === words(q).join(' ') || countWords(words(q), owned[0].title) === 0);
  const best = browsing ? owned.length : OWNED_FIRST;
  const seen = new Set(owned.map((song) => nameKey(song.artist, song.title)));
  const others = online.filter((hit) => !seen.has(nameKey(hit.artist, hit.title)));
  return [...owned.slice(0, best), ...others, ...owned.slice(best)];
}

/**
 * Marks the songs that Nightingale has, with their hash and whether they can be sung now. The path counts too: it has the
 * name a song was asked for with, and the tags in the file may say it differently.
 */
export function markSongs<T extends Hit>(hits: T[], songs: any[]): (T & { hash?: string; ready?: boolean })[] {
  const known = new Map<string, any>();
  for (const song of songs) {
    const [artist, ...title] = path.parse(String(song.path)).name.split(' - ');
    for (const key of [nameKey(artist, title.join(' - ')), nameKey(String(song.artist), String(song.title))]) {
      if (!known.get(key)?.is_analyzed) known.set(key, song);
    }
  }
  return hits.map((hit) => {
    const song = known.get(nameKey(hit.artist, hit.title));
    return song ? { ...hit, hash: song.file_hash, ready: song.is_analyzed === true } : hit;
  });
}
