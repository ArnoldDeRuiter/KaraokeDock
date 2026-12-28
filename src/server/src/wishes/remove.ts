import { mkdir, readdir, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { query } from '../db.js';
import { logger } from '../logger.js';
import type { Nightingale } from './clients.js';
import type { WishesConfig } from './config.js';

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

export interface RemovedSong {
  /** The path below the folder of removed songs. */
  id: string;
  artist: string;
  title: string;
  /** Year, month and day. */
  removed: string;
  daysLeft: number;
}

interface Kept extends RemovedSong { hash: string | null; original: string }

type Server = Pick<Nightingale, 'songs' | 'deleteCache' | 'dropFromPlaybackQueue' | 'scan'>;

/**
 * Kept as "<day> <hash>/<path it had>.removed", so that everything needed to put it back is in the name.
 * Version 0.10.0 of the TV app wrote "<day> <artist> - <title> <start of the hash>.<type>.removed", all in one folder.
 */
function readKept(id: string, now: number): Kept | null {
  const parts = /^(\d{4}-\d{2}-\d{2}) ([0-9a-f]{8,64})\/(.+)\.removed$/.exec(id);
  const old = parts ? null : /^(\d{4}-\d{2}-\d{2}) ([^/]+) [0-9a-f]{8}(\.[^./]+)\.removed$/.exec(id);
  const day = parts?.[1] ?? old?.[1];
  if (!day || Number.isNaN(Date.parse(day))) return null;
  const name = old ? old[2] : path.parse(parts![3]).name;
  const cut = name.indexOf(' - ');
  const artist = cut < 0 ? '' : name.slice(0, cut);
  return {
    id, artist, title: cut < 0 ? name : name.slice(cut + 3), removed: day,
    daysLeft: Math.max(0, Math.ceil(KEEP_DAYS - (now - Date.parse(day)) / DAY_MS)),
    hash: parts?.[2] ?? null, original: parts?.[3] ?? path.join(artist || 'Unknown', `${name}${old![3]}`),
  };
}

async function allKept(songsDir: string, now = Date.now()): Promise<Kept[]> {
  const files = await readdir(path.join(songsDir, FOLDER), { recursive: true }).catch(() => [] as string[]);
  return files.map((id) => readKept(id, now)).filter((song) => song !== null);
}

/** The newest first. */
export async function listRemoved(songsDir: string): Promise<RemovedSong[]> {
  return (await allKept(songsDir))
    .sort((a, b) => b.removed.localeCompare(a.removed) || a.title.localeCompare(b.title))
    .map(({ id, artist, title, removed, daysLeft }) => ({ id, artist, title, removed, daysLeft }));
}

/** Removes the folders a file was in, as far as they are empty. */
async function tidy(top: string, file: string): Promise<void> {
  for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) {
    if (!await rmdir(path.join(top, dir)).then(() => true, () => false)) return;
  }
}

/** Deletes what was removed more than a month ago, and what Nightingale made of it. */
export async function emptyRemoved(songsDir: string, nightingale: Pick<Server, 'songs' | 'deleteCache'>, now = Date.now()): Promise<number> {
  const old = (await allKept(songsDir, now)).filter((song) => now - Date.parse(song.removed) >= KEEP_DAYS * DAY_MS);
  if (!old.length) return 0;
  // The same file may have been asked for again. Then its lyrics and music are in use.
  const inUse = new Set((await nightingale.songs()).map((row) => row.file_hash));
  for (const song of old) {
    if (song.hash && !inUse.has(song.hash)) await nightingale.deleteCache(song.hash);
    await rm(path.join(songsDir, FOLDER, song.id), { force: true });
    await tidy(path.join(songsDir, FOLDER), song.id);
  }
  return old.length;
}

/** Lets Nightingale look at the folder again, and waits until it sees the change. */
async function scanUntil(nightingale: Pick<Server, 'songs' | 'scan'>, pauseMs: number, done: (songs: any[]) => boolean): Promise<any[]> {
  await nightingale.scan();
  for (const end = Date.now() + GONE_MS; ;) {
    const songs = await nightingale.songs();
    if (done(songs) || Date.now() > end) return songs;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

/** Puts a removed song back where it was. Never replaces a song that is there now. */
export async function restoreSong(
  config: WishesConfig, nightingale: Pick<Server, 'songs' | 'scan'>, id: string, pauseMs = 500,
): Promise<{ status: number; body: unknown }> {
  // Only what is in the list, so no path from outside is ever used.
  const song = (await allKept(config.songsDir)).find((kept) => kept.id === id);
  if (!song) return { status: 404, body: { error: 'This song is not kept any more' } };
  const { dir, name } = path.parse(song.original);
  const there = await readdir(path.join(config.songsDir, dir)).catch(() => [] as string[]);
  if (there.some((file) => path.parse(file).name === name)) return { status: 409, body: { error: 'This song is there already' } };
  try {
    await mkdir(path.join(config.songsDir, dir), { recursive: true });
    await rename(path.join(config.songsDir, FOLDER, song.id), path.join(config.songsDir, song.original));
    await tidy(path.join(config.songsDir, FOLDER), song.id);
    logger.info(`[wishes] put "${song.original}" back`);
  } catch (error) {
    logger.warn(`[wishes] could not put "${song.original}" back:`, error);
    return { status: 500, body: { error: 'The song could not be put back' } };
  }
  const isIt = (row: any) => String(row.path).endsWith(`/${song.original}`);
  const songs = await scanUntil(nightingale, pauseMs, (rows) => rows.some(isIt)).catch(() => []);
  const row = songs.find(isIt);
  return { status: 200, body: { message: `${song.title} is back`, hash: row?.file_hash ?? null, ready: row?.is_analyzed === true } };
}

export async function removeSong(
  config: WishesConfig,
  nightingale: Server,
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

    const kept = path.join(config.songsDir, FOLDER, `${new Date().toISOString().slice(0, 10)} ${hash}`, `${relative}${ENDING}`);
    await mkdir(path.dirname(kept), { recursive: true });
    await rename(path.join(config.songsDir, relative), kept);
    await tidy(config.songsDir, relative);
    logger.info(`[wishes] removed "${relative}" from the karaoke songs`);
    // A list may bring the song back later, so it no longer counts as ready.
    await query(`DELETE FROM song_wishes WHERE song_path = $1 AND status = 'ready'`, [relative]);
    await nightingale.dropFromPlaybackQueue(hash);
    // What Nightingale made of the song stays until the file goes, so that it is ready at once when it is put back.
    await scanUntil(nightingale, pauseMs, (rows) => !rows.some((row) => row.file_hash === hash));
    await emptyRemoved(config.songsDir, nightingale).catch((error) => logger.warn('[wishes] old removed songs stay for now:', error));
    return { status: 200, body: { message: `${song.title} is removed` } };
  } catch (error) {
    logger.warn(`[wishes] could not remove ${hash}:`, error);
    return { status: 502, body: { error: 'Nightingale does not answer right now' } };
  }
}
