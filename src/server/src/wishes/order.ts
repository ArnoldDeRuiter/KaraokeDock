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
