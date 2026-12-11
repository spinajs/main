import type { CacheEntry } from '@spinajs/cache';

// READ_ENTRY splits the first two lines on ','; every item is URI-encoded and follows a ',', so an empty item counts.
const list = (items: readonly string[]): string => items.map((item) => `,${encodeURIComponent(item)}`).join('');

function unlist(text: string): string[] {
  return text === '' ? [] : text.slice(1).split(',').map(decodeURIComponent);
}

/** Tags, versions, `storedAt,ttlMs,swrMs` and the value in base64, one per line. */
export function encodeEntry(entry: CacheEntry): string {
  const value = Buffer.from(entry.value.buffer, entry.value.byteOffset, entry.value.byteLength).toString('base64');
  return `${list(entry.tags)}\n${list(entry.versions)}\n${entry.storedAt},${entry.ttlMs},${entry.swrMs}\n${value}`;
}

/** undefined for text this package did not write. */
export function decodeEntry(text: string): CacheEntry | undefined {
  const lines = text.split('\n');
  if (lines.length !== 4) return undefined;
  const times = lines[2].split(',').map(Number);
  if (times.length !== 3 || !times.every(Number.isFinite)) return undefined;
  try {
    return { tags: unlist(lines[0]), versions: unlist(lines[1]), storedAt: times[0], ttlMs: times[1], swrMs: times[2], value: Buffer.from(lines[3], 'base64') };
  } catch {
    return undefined;
  }
}
