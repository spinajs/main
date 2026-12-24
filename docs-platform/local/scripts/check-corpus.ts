import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadPackedDocs } from '@docs-platform/core/store';

import { buildDocsCache } from '../src/build-cache.ts';
import { builderFingerprint, readDocsSnapshot } from '../src/content-key.ts';
import { IndexCache } from '../src/index-cache.ts';
import { DEFAULT_REPO_ROOT } from '../src/repo.ts';

// Measured on 2026-12-03 (dm plan); when one fails, tune SEARCH_QUERY_OPTIONS in core, not these rows.
const EXPECTATIONS: readonly { query: string; pageId: string; within: number }[] = [
  { query: 'register service', pageId: 'di/01-registering-services', within: 3 },
  { query: 'child container', pageId: 'di/05-child-containers', within: 1 },
  { query: 'route middleware', pageId: 'http/14-route-middlewares', within: 1 },
  { query: 'singleton lifetime', pageId: 'di/04-lifetimes', within: 3 },
  { query: 'migration rollback', pageId: 'orm/31-running-migrations', within: 3 },
  { query: 'inject config value', pageId: 'configuration/07-injecting-config-values', within: 1 },
  { query: 'asValue', pageId: 'di/09-values-and-value-maps', within: 1 },
];

const elapsed = (since: number): string => `${String(Math.round(performance.now() - since))} ms`;
const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(0)} MB`;

const cacheDir = await mkdtemp(join(tmpdir(), 'dl-corpus-'));
let failures = 0;
try {
  const fingerprint = await builderFingerprint();
  let started = performance.now();
  const snapshot = await readDocsSnapshot(DEFAULT_REPO_ROOT, fingerprint);
  console.log(`content key: ${String(snapshot.files.length)} pages in ${elapsed(started)}`);

  started = performance.now();
  const cache = new IndexCache(cacheDir);
  const built = await buildDocsCache({ repoRoot: DEFAULT_REPO_ROOT, cache, fingerprint });
  console.log(`cold build (in process): ${String(built.pageCount)} pages, ${String(built.sectionCount)} sections in ${elapsed(started)}`);

  const heapBefore = process.memoryUsage().heapUsed;
  started = performance.now();
  const { store } = await loadPackedDocs(cache.source(built.key));
  console.log(`cache load: ${elapsed(started)}, heap +${mb(process.memoryUsage().heapUsed - heapBefore)}, rss ${mb(process.memoryUsage().rss)}`);

  for (const { query, pageId, within } of EXPECTATIONS) {
    const ranked = [...new Set(store.search(query, { limit: 25 }).map((hit) => hit.pageId))];
    const rank = ranked.indexOf(pageId) + 1;
    const ok = rank > 0 && rank <= within;
    if (!ok) failures += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} "${query}" -> ${pageId} rank ${rank === 0 ? 'none' : String(rank)} (want <= ${String(within)}); top: ${ranked.slice(0, 3).join(', ')}`);
  }
} finally {
  await rm(cacheDir, { recursive: true, force: true });
}
process.exitCode = failures === 0 ? 0 : 1;
