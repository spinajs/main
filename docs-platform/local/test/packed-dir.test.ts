import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { packedDirSource } from '../src/packed-dir.ts';

describe('packedDirSource', () => {
  let dir = '';
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads packed json files by name', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dp-packed-'));
    await writeFile(join(dir, 'manifest.json'), '{"a":1}');
    await expect(packedDirSource(dir)('manifest.json')).resolves.toBe('{"a":1}');
  });

  it('refuses names that could leave the folder', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dp-packed-'));
    const read = packedDirSource(dir);
    await expect(read('../secret.json')).rejects.toThrow(/Invalid packed file name/);
    await expect(read('.hidden.json')).rejects.toThrow(/Invalid packed file name/);
    await expect(read('notes.md')).rejects.toThrow(/Invalid packed file name/);
  });
});
