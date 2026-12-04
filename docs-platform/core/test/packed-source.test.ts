import { describe, expect, it } from 'vitest';

import { packIndex } from '../src/pack/pack-index.ts';
import { inMemoryPackedSource, isPackedManifest, parsePageChunk, readPackedFiles } from '../src/pack/packed-source.ts';
import { FIXTURE_COMMIT, FIXTURE_PAGE_COUNT, fixtureIndex } from './support/fixture-index.ts';

describe('readPackedFiles', () => {
  it('reads the manifest, every page chunk and the search index through the source', async () => {
    const { files } = packIndex(await fixtureIndex(), { chunkTargetBytes: 2000 });
    const requested: string[] = [];
    const source = inMemoryPackedSource(files);
    const packed = await readPackedFiles((path) => {
      requested.push(path);
      return source(path);
    });
    expect(packed.manifest.commit).toBe(FIXTURE_COMMIT);
    expect(packed.pages).toHaveLength(FIXTURE_PAGE_COUNT);
    expect(requested[0]).toBe('manifest.json');
    expect(requested).toContain('search.json');
    expect(packed.manifest.pageChunks.length).toBeGreaterThan(1);
  });

  it('rejects an unknown file and a foreign manifest', async () => {
    await expect(inMemoryPackedSource(new Map())('manifest.json')).rejects.toThrow(/manifest\.json/);
    await expect(readPackedFiles(() => Promise.resolve('{"formatVersion":2}'))).rejects.toThrow(/unsupported format/);
  });

  it('validates manifests and chunks', () => {
    expect(isPackedManifest({ formatVersion: 1 })).toBe(false);
    expect(() => parsePageChunk('[{"id":1}]', 'pages-000.json')).toThrow(/pages-000\.json/);
  });
});
