import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DocsIndexNotReadyError, LiveDocs } from '@docs-platform/core/store';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CACHE_SITE_ORIGIN, buildDocsCache } from '../src/build-cache.ts';
import type { CacheBuilder } from '../src/child-builder.ts';
import { parseBuildResult } from '../src/child-builder.ts';
import { IndexCache } from '../src/index-cache.ts';
import { createLogger } from '../src/log.ts';
import { DocsRefresher } from '../src/refresher.ts';
import { createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';

describe('DocsRefresher', () => {
  let repo: FixtureRepo;
  let dir: string;
  let cache: IndexCache;
  let live: LiveDocs;
  let builds: number;
  let lines: string[];

  const inProcess: CacheBuilder = (repoRoot, cacheDir) => {
    builds += 1;
    return buildDocsCache({ repoRoot, cache: new IndexCache(cacheDir), fingerprint: 'fp' });
  };

  const refresher = (build: CacheBuilder = inProcess, siteOrigin?: string): DocsRefresher =>
    new DocsRefresher({ live, repoRoot: repo.root, cache, fingerprint: 'fp', build, siteOrigin, log: createLogger((text) => lines.push(text)) });

  beforeEach(async () => {
    repo = await createFixtureRepo();
    dir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
    cache = new IndexCache(dir);
    live = new LiveDocs({ commit: 'pending', siteOrigin: CACHE_SITE_ORIGIN, message: 'still building' });
    builds = 0;
    lines = [];
  });

  afterEach(async () => {
    await repo.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  it('builds, loads and reports the repository head', async () => {
    expect(() => live.store.search('singleton')).toThrow(DocsIndexNotReadyError);
    await refresher().refresh();
    expect(live.store.search('singleton')[0]?.pageId).toBe('di/04-lifetimes');
    expect(live.info.commit).toBe(repo.git('rev-parse', 'HEAD').trim());
    expect(builds).toBe(1);
    expect(lines.join('')).toContain('docs index ready: 9 pages');
  });

  it('does nothing when the docs did not change', async () => {
    const subject = refresher();
    await subject.refresh();
    const key = subject.key;
    await subject.refresh();
    expect(subject.key).toBe(key);
    expect(builds).toBe(1);
  });

  it('rebuilds after a tracked edit and serves the new text', async () => {
    const subject = refresher();
    await subject.refresh();
    await repo.write('docs/di/04-lifetimes.md', '# Lifetimes\n\n## Scoped\n\nquokkaword lives here.\n');
    await subject.refresh();
    expect(builds).toBe(2);
    expect(live.store.search('quokkaword')[0]?.pageId).toBe('di/04-lifetimes');
  });

  it('reuses a cache an earlier process built', async () => {
    await buildDocsCache({ repoRoot: repo.root, cache, fingerprint: 'fp' });
    await refresher().refresh();
    expect(builds).toBe(0);
    expect(live.current).toBeDefined();
  });

  it('folds overlapping refresh calls into one follow-up run', async () => {
    const subject = refresher();
    await Promise.all([subject.refresh(), subject.refresh(), subject.refresh()]);
    await subject.whenIdle();
    expect(builds).toBe(1);
  });

  it('keeps going after a failed build and says so in tool errors', async () => {
    await refresher(() => Promise.reject(new Error('boom'))).refresh();
    expect(() => live.store.listPackages()).toThrow(/could not be built: boom/);
    expect(lines.join('')).toContain('docs index refresh failed');
  });

  it('applies a configured site origin', async () => {
    await refresher(inProcess, 'http://localhost:4321').refresh();
    expect(live.store.getPage('di')?.siteUrl).toBe('http://localhost:4321/di/');
  });
});

describe('parseBuildResult', () => {
  it('reads the last stdout line', () => {
    expect(parseBuildResult('noise\n{"key":"k","reused":true,"ms":3}\n')).toEqual({ key: 'k', reused: true, ms: 3 });
    expect(parseBuildResult('not json')).toBeUndefined();
  });
});
