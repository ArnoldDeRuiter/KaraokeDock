import express, { type RequestHandler, type Router } from 'express';
import { resolveQueueRequester } from '../authenticatedSinger.js';
import { query } from '../db.js';
import { logger } from '../logger.js';
import { Nightingale, searchSongs, songsOfList } from './clients.js';
import { getWishesConfig } from './config.js';
import { musicLibrary } from './library.js';
import { markSongs, orderHits } from './order.js';
import { listRemoved, removeSong, restoreSong } from './remove.js';
import { addList, addWish, checkWish, countWaiting, listWishes, ownedSong } from './service.js';

const MAX_LENGTH = 200;
const MAX_LIST_TEXT = 20_000;

const text = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

export function createWishesRoutes(deps: {
  adminGuard: RequestHandler;
  searchLimiter: RequestHandler;
  queueLimiter: RequestHandler;
  onChange: () => void;
}): Router {
  const router = express.Router();
  const config = getWishesConfig();

  router.get('/wishes', async (_req, res) => {
    res.json({ enabled: config !== null, wishes: config ? await listWishes() : [], waiting: config ? await countWaiting() : 0 });
  });
  if (!config) return router;

  router.get('/wishes/search', deps.searchLimiter, async (req, res) => {
    const q = text(req.query.q).slice(0, MAX_LENGTH);
    if (!q) return res.json([]);
    const titlesFirst = req.query.titles === '1';
    const library = musicLibrary(config.musicDir);
    const artist = titlesFirst ? null : await library?.artist(q) ?? null;
    const [owned, online, known] = await Promise.all([
      library?.search(q, titlesFirst) ?? [],
      searchSongs(q, titlesFirst, artist).catch((error) => {
        logger.warn('[wishes] song search failed:', error);
        return null;
      }),
      new Nightingale(config).songs().catch(() => []),   // only for the marks
    ]);
    if (!online && !owned.length) return res.status(502).json({ error: 'Song search is not available right now' });
    // Songs with a `file` are in the music folder already and need no download.
    const others = await Promise.all((online ?? [])
      .map(async (hit) => ({ ...hit, ...await library?.find(hit.artist, hit.title) })));
    res.json(markSongs(orderHits(titlesFirst ? null : q, owned.map((song, index) => ({ id: -1 - index, ...song })), others), known));
  });

  router.post('/wishes', deps.queueLimiter, async (req, res) => {
    const file = typeof req.body?.file === 'string' && req.body.file ? req.body.file : null;
    const owned = file ? await ownedSong(config, file) : null;
    if (file && !owned) return res.status(404).json({ error: 'This song is no longer in the music folder' });
    const artist = text(owned?.artist ?? req.body?.artist);
    const title = text(owned?.title ?? req.body?.title);
    if (!artist || !title || artist.length > MAX_LENGTH || title.length > MAX_LENGTH) {
      return res.status(400).json({ error: 'artist and title required' });
    }
    const singer = await resolveQueueRequester(req.headers['x-session-token'], req.body);
    if (!singer) return res.status(400).json({ error: 'Enter your name first' });
    const { status, body } = await addWish(config, artist, title, singer, file);
    if (status === 201) deps.onChange();
    res.status(status).json(body);
  });

  router.post('/wishes/list', deps.queueLimiter, async (req, res) => {
    const list = typeof req.body?.list === 'string' ? req.body.list.slice(0, MAX_LIST_TEXT) : '';
    const found = await songsOfList(list, config.maxList).catch((error) => {
      logger.warn('[wishes] list failed:', error);
      return null;
    });
    if (!found) return res.status(502).json({ error: 'This playlist cannot be read. Is it public?' });
    const songs = found.songs.map((song) => ({ artist: text(song.artist), title: text(song.title) }))
      .filter((song) => song.artist && song.title && song.artist.length <= MAX_LENGTH && song.title.length <= MAX_LENGTH);
    if (!songs.length) return res.status(400).json({ error: 'No songs found. Write "artist - title" on every line' });
    const singer = await resolveQueueRequester(req.headers['x-session-token'], req.body);
    if (!singer) return res.status(400).json({ error: 'Enter your name first' });
    const counts = await addList(config, songs, singer);
    if (counts.added) deps.onChange();
    res.status(201).json({ ...counts, unread: found.unread.slice(0, 10) });
  });

  // Takes a song out of Nightingale. Its file is kept for a month, and the music folder is never touched.
  router.post('/wishes/remove', deps.queueLimiter, async (req, res) => {
    const hash = text(req.body?.hash);
    if (!/^[0-9a-f]{8,64}$/.test(hash)) return res.status(400).json({ error: 'invalid song' });
    const { status, body } = await removeSong(config, new Nightingale(config), hash);
    if (status === 200) deps.onChange();
    res.status(status).json(body);
  });

  router.get('/wishes/removed', deps.searchLimiter, async (_req, res) => {
    res.json(await listRemoved(config.songsDir));
  });

  router.post('/wishes/restore', deps.queueLimiter, async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const { status, body } = await restoreSong(config, new Nightingale(config), id);
    if (status === 200) deps.onChange();
    res.status(status).json(body);
  });

  router.post('/wishes/:id/check', deps.queueLimiter, async (req, res) => {
    if (!/^\d{1,9}$/.test(String(req.params.id))) return res.status(400).json({ error: 'invalid id' });
    const { status, body } = await checkWish(config, Number(req.params.id));
    if (status === 200) deps.onChange();
    res.status(status).json(body);
  });

  // Only forgets the wish: a download or file that already exists stays.
  router.delete('/wishes/:id', deps.adminGuard, async (req, res) => {
    if (!/^\d{1,9}$/.test(String(req.params.id))) return res.status(400).json({ error: 'invalid id' });
    await query('DELETE FROM song_wishes WHERE id = $1', [Number(req.params.id)]);
    deps.onChange();
    res.status(204).end();
  });

  return router;
}
