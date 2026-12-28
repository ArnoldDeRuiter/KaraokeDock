import { mkdir, readdir, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { query } from '../db.js';
import { logger } from '../logger.js';
import type { Nightingale } from './clients.js';
import type { WishesConfig } from './config.js';
import { safeSegment } from './match.js';

// Inside the songs folder, so that moving is only a rename. Nightingale does not see files that end in ".removed".
const FOLDER = '.removed';
const ENDING = '.removed';
const KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
const GONE_MS = 15_000;

/** The song in our folder. Nightingale may know that folder by another path, so only the end has to be the same. */
export async function insideSongs(songsDir: string, songPath: string): Promise<string | null> {
  const parts = songPath.split('/').filter(Boolean);
  if (parts.includes('..') || parts.includes('.')) return null;
  for (let i = 0; i < parts.length; i++) {
    const relative = path.join(...parts.slice(i));
    if ((await stat(path.join(songsDir, relative)).catch(() => null))?.isFile()) return relative;
  }
  return null;
}

/** Deletes what was removed more than a month ago. The day is in the name: renaming keeps the old file times. */
export async function emptyRemoved(songsDir: string, now = Date.now()): Promise<number> {
  let deleted = 0;
  for (const name of await readdir(path.join(songsDir, FOLDER)).catch(() => [] as string[])) {
    const day = /^(\d{4}-\d{2}-\d{2}) /.exec(name);
    if (!day || !name.endsWith(ENDING) || now - Date.parse(day[1]) < KEEP_DAYS * DAY_MS) continue;
    await rm(path.join(songsDir, FOLDER, name), { force: true });
    deleted++;
  }
  return deleted;
}

export async function removeSong(
  config: WishesConfig,
  nightingale: Pick<Nightingale, 'songs' | 'deleteCache' | 'dropFromPlaybackQueue' | 'scan'>,
  hash: string,
  pauseMs = 500,
): Promise<{ status: number; body: unknown }> {
  try {
    const song = (await nightingale.songs()).find((row) => row.file_hash === hash);
    if (!song) return { status: 404, body: { error: 'This song is gone already' } };
    const relative = await insideSongs(config.songsDir, String(song.path));
    if (!relative) return { status: 409, body: { error: 'This song is not in the karaoke folder' } };
    const open = await query(
      `SELECT 1 FROM song_wishes WHERE song_path = $1 AND status NOT IN ('ready', 'failed')`, [relative],
    );
    if (open.rows[0]) return { status: 409, body: { error: 'This song is still being prepared' } };

    const name = `${new Date().toISOString().slice(0, 10)} ${safeSegment(`${song.artist} - ${song.title}`)} ${hash.slice(0, 8)}`;
    await mkdir(path.join(config.songsDir, FOLDER), { recursive: true });
    await rename(
      path.join(config.songsDir, relative), path.join(config.songsDir, FOLDER, `${name}${path.extname(relative)}${ENDING}`),
    );
    await rmdir(path.dirname(path.join(config.songsDir, relative))).catch(() => {}); // only when it is empty
    logger.info(`[wishes] removed "${relative}" from the karaoke songs`);
    // A list may bring the song back later, so it no longer counts as ready.
    await query(`DELETE FROM song_wishes WHERE song_path = $1 AND status = 'ready'`, [relative]);
    await emptyRemoved(config.songsDir);

    await nightingale.dropFromPlaybackQueue(hash);
    await nightingale.deleteCache(hash);
    await nightingale.scan();
    for (const end = Date.now() + GONE_MS; Date.now() < end;) {
      if (!(await nightingale.songs()).some((row) => row.file_hash === hash)) break;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    return { status: 200, body: { message: `${song.title} is removed` } };
  } catch (error) {
    logger.warn(`[wishes] could not remove ${hash}:`, error);
    return { status: 502, body: { error: 'Nightingale does not answer right now' } };
  }
}
