import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixtureIndex } from '@docs-platform/core/testing';
import { loadPackedDocs } from '@docs-platform/core/store';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildDocsCache } from '../src/build-cache.ts';
import { IndexCache } from '../src/index-cache.ts';
import { loadIndexFile } from '../src/index-file.ts';
import { PRIVATE_WORD, UNTRACKED_WORD, createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '../bin/build-docs-cache.mjs');

describe('buildDocsCache', () => {
  let repo: FixtureRepo;
  let dir: string;
  let cache: IndexCache;

  beforeEach(async () => {
    repo = await createFixtureRepo();
    dir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
    cache = new IndexCache(dir);
  });

  afterEach(async () => {
    await repo.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  it('builds once, then reuses the cache', async () => {
    const first = await buildDocsCache({ repoRoot: repo.root, cache, fingerprint: 'fp' });
    expect(first).toMatchObject({ reused: false, pageCount: 9 });
    expect(await buildDocsCache({ repoRoot: repo.root, cache, fingerprint: 'fp' })).toMatchObject({ key: first.key, reused: true });
  });

  it('never writes private or untracked pages into the cache', async () => {
    const { key } = await buildDocsCache({ repoRoot: repo.root, cache, fingerprint: 'fp' });
    const names = await readdir(join(dir, key));
    const text = (await Promise.all(names.map((name) => readFile(join(dir, key, name), 'utf8')))).join('\n');
    expect(text).not.toMatch(new RegExp(`${PRIVATE_WORD}|${UNTRACKED_WORD}|superpowers/|Secret plan|Roadmap`));
  });

  it('produces files the core store loads and searches', async () => {
    const { key } = await buildDocsCache({ repoRoot: repo.root, cache, fingerprint: 'fp' });
    const { store, info } = await loadPackedDocs(cache.source(key), { commit: 'abc' });
    expect(info.commit).toBe('abc');
    expect(store.search('singleton')[0]?.pageId).toBe('di/04-lifetimes');
  });

  it('runs through the node bin and prints one JSON line', () => {
    const result = spawnSync(process.execPath, [BIN, '--repo', repo.root, '--cache-dir', dir], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ reused: false, pageCount: 9 });
    expect(result.stderr).toContain('[spinajs-docs] info built docs index cache');
  });
});

describe('loadIndexFile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dl-index-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('serves a prebuilt docs-index.json', async () => {
    const file = join(dir, 'docs-index.json');
    await writeFile(file, JSON.stringify(await fixtureIndex()));
    const docs = await loadIndexFile(file, { siteOrigin: 'http://localhost:4321' });
    expect(docs.info.pageCount).toBe(9);
    expect(docs.store.getPage('di')?.siteUrl).toBe('http://localhost:4321/di/');
  });

  it('refuses a file that is not an index or holds private pages', async () => {
    const notIndex = join(dir, 'x.json');
    await writeFile(notIndex, '{"version":2}');
    await expect(loadIndexFile(notIndex, {})).rejects.toThrow(/not a version 1 docs index/);

    const index = await fixtureIndex();
    const [page] = index.pages;
    if (!page) throw new Error('fixture has no pages');
    const leaked = join(dir, 'leaked.json');
    await writeFile(leaked, JSON.stringify({ ...index, pages: [...index.pages, { ...page, id: 'superpowers/x', sourcePath: 'superpowers/x.md' }] }));
    await expect(loadIndexFile(leaked, {})).rejects.toThrow(/private/);
  });
});
