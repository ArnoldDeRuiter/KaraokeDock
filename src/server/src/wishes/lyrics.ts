import { median, words } from './match.js';

export interface Segment { text: string; start?: number; end?: number; words?: { word: string; start?: number | null }[] }
interface Line { start: number; text: string }

const MIN_MATCHED = 0.8;
// How far half of the lines may be from the shift that fits best, in seconds.
const MAX_SPREAD = 0.4;
// How much earlier than sung the words are shown, in seconds, on top of the player's own small lead.
export const LYRICS_LEAD = 0.2;

export function parseLrc(lrc: string): Line[] {
  const lines: Line[] = [];
  for (const row of lrc.split(/\r?\n/)) {
    const match = /^\s*((?:\[\d+:\d+(?:[.:]\d+)?\]\s*)+)(.*)$/.exec(row);
    if (!match) continue;
    const text = match[2].replace(/<\d+:[\d.:]+>/g, '').replace(/\s+/g, ' ').trim();
    for (const [, minutes, seconds] of match[1].matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)) {
      lines.push({ start: Number(minutes) * 60 + Number(seconds.replace(':', '.')), text });
    }
  }
  return lines.sort((a, b) => a.start - b.start);
}

function formatLrc(lines: Line[], shift: number): string {
  return lines.map(({ start, text }) => {
    const hundredths = Math.max(0, Math.round((start + shift) * 100));
    const pad = (value: number) => String(value).padStart(2, '0');
    return `[${pad(Math.floor(hundredths / 6000))}:${pad(Math.floor(hundredths / 100) % 60)}.${pad(hundredths % 100)}]${text}`;
  }).join('\n');
}

/** Index pairs of the longest common subsequence. */
function commonWords(a: string[], b: string[]): [number, number][] {
  const width = b.length + 1;
  const length = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      length[i * width + j] = a[i] === b[j]
        ? length[(i + 1) * width + j + 1] + 1
        : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (length[(i + 1) * width + j] >= length[i * width + j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * Nightingale places most lines well but can be seconds off around long notes and ad-libs. Timed lyrics are
 * right for every line, but often made for another edition of the song that starts earlier or later. This
 * picks the timed lyrics that agree best with what Nightingale heard and shifts them to this recording.
 * Null when none clearly fit.
 */
export function fitTimedLyrics(heard: Segment[], candidates: string[]): string | null {
  const sung = heard.flatMap((segment) => segment.words ?? [])
    .flatMap(({ word, start }) => (typeof start === 'number' ? words(word).map((text) => ({ text, start })) : []))
    .slice(0, 5000);
  let best: { spread: number; lrc: string } | null = null;
  for (const lrc of new Set(candidates)) {
    const lines = parseLrc(lrc);
    const written = lines.flatMap((line) => words(line.text).map((text, index) => ({ text, start: line.start, first: index === 0 })))
      .slice(0, 5000);
    const total = written.filter(({ first }) => first).length;
    const offsets = commonWords(written.map(({ text }) => text), sung.map(({ text }) => text))
      .filter(([i]) => written[i].first)
      .map(([i, j]) => sung[j].start - written[i].start);
    if (!total || offsets.length < total * MIN_MATCHED) continue;
    const shift = median(offsets);
    const spread = median(offsets.map((offset) => Math.abs(offset - shift)));
    if (spread <= MAX_SPREAD && (!best || spread < best.spread)) best = { spread, lrc: formatLrc(lines, shift) };
  }
  return best?.lrc ?? null;
}

/**
 * The transcript as Enhanced LRC (a time for every word), `lead` seconds earlier. Words never start before
 * the word in front of them. An empty line marks the end of a line that is followed by a pause.
 */
export function toLeadingLrc(segments: Segment[], lead = LYRICS_LEAD): string | null {
  const stamp = (seconds: number) => {
    const ms = Math.max(0, Math.round((seconds - lead) * 1000));
    const pad = (value: number, size = 2) => String(value).padStart(size, '0');
    return `${pad(Math.floor(ms / 60_000))}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  };
  const lines = segments.flatMap((segment) => {
    const tokens: { text: string; start: number }[] = [];
    for (const { word, start } of segment.words ?? []) {
      const text = word.replace(/[<>\r\n]/g, ' ').trim();
      if (!text) continue;
      const previous = tokens.at(-1);
      if (typeof start === 'number') tokens.push({ text, start: Math.max(start, previous?.start ?? 0) });
      else if (previous) previous.text += ` ${text}`;
      else if (typeof segment.start === 'number') tokens.push({ text, start: segment.start });
      else return [];
    }
    return tokens.length ? [{ tokens, end: segment.end }] : [];
  }).sort((a, b) => a.tokens[0].start - b.tokens[0].start);
  // Better no change than lost lyrics.
  if (!lines.length || lines.length < segments.filter(({ text }) => text.trim()).length) return null;
  return lines.flatMap(({ tokens, end }, index) => {
    const line = `[${stamp(tokens[0].start)}]${tokens.map(({ text, start }) => `<${stamp(start)}>${text}`).join(' ')}`;
    const next = lines[index + 1]?.tokens[0].start ?? Infinity;
    return typeof end === 'number' && end > tokens.at(-1)!.start && end < next ? [line, `[${stamp(end)}]`] : [line];
  }).join('\n');
}
