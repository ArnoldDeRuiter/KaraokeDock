/** Comparable form of an artist or title: no accents, punctuation, "feat." or version suffixes. */
export function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\s[([]?(feat|ft|featuring)\.?\s.*$/, '')
    .replace(/\s*[([][^)\]]*\b(remaster(ed)?|version|edit|mono|stereo)\b[^)\]]*[)\]]/g, '')
    .replace(/\s-\s.*\b(remaster(ed)?|version|edit|mono|stereo)\b.*$/, '')
    .replace(/['’`´.]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^the /, '')
    .trim();
}

export function sameName(a: string, b: string): boolean {
  const left = normalize(a);
  return left !== '' && left === normalize(b);
}

/** One path segment that is safe on Linux and over SMB. */
export function safeSegment(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 100)
    .replace(/^[. ]+|[. ]+$/g, '');
  return cleaned || 'Unknown';
}
