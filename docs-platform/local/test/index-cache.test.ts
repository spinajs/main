import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IndexCache } from '../src/index-cache.ts';

const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);
const KEY_C = 'c'.repeat(32);
const FILES = new Map([
  ['manifest.json', '{"m":1}'],
  ['search.json', '{}'],
]);

describe('IndexCache', () => {
  let dir: string;
  let cache: IndexCache;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
    cache = new IndexCache(dir);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes a key folder and reads its files', async () => {
    expect(await cache.has(KEY_A)).toBe(false);
    await cache.write(KEY_A, FILES);
    expect(await cache.has(KEY_A)).toBe(true);
    expect(await cache.source(KEY_A)('manifest.json')).toBe('{"m":1}');
    expect((await readdir(dir)).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('accepts a second write of the same key', async () => {
    await cache.write(KEY_A, FILES);
    await expect(cache.write(KEY_A, FILES)).resolves.toBe(join(dir, KEY_A));
  });

  it('keeps the current key and the newest other one', async () => {
    for (const [key, age] of [[KEY_A, 300], [KEY_B, 200], [KEY_C, 100]] as const) {
      await cache.write(key, FILES);
      const when = new Date(Date.now() - age * 1000);
      await utimes(join(dir, key), when, when);
    }
    await cache.prune(KEY_A);
    expect((await readdir(dir)).sort()).toEqual([KEY_A, KEY_C]);
  });

  it('refuses keys and file names that could leave the cache folder', async () => {
    await expect(cache.has('../x')).rejects.toThrow(/Invalid/);
    await cache.write(KEY_A, FILES);
    await expect(cache.source(KEY_A)('../manifest.json')).rejects.toThrow(/Invalid/);
  });
});
