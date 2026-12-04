import { packIndex, type PackBudget } from '@docs-platform/core/pack';
import { buildDocsIndex } from '@docs-platform/model/build-index';
import { DEFAULT_SITE_ORIGIN } from '@docs-platform/model/site-origin';

import { readDocsSnapshot } from './content-key.ts';
import type { IndexCache } from './index-cache.ts';
import { git } from './repo.ts';

const MIB = 1024 * 1024;

// No 128 MB isolate here; the guard only stops a runaway corpus (about 10x today's size).
export const LOCAL_PACK_BUDGET: PackBudget = { pagesBytes: 200 * MIB, searchBytes: 120 * MIB };

// Baked into cached manifests; the server overrides it at load time when an origin is configured.
export const CACHE_SITE_ORIGIN = DEFAULT_SITE_ORIGIN;

export interface BuildCacheResult {
  key: string;
  reused: boolean;
  ms: number;
  pageCount?: number;
  sectionCount?: number;
}

export async function buildDocsCache(options: { repoRoot: string; cache: IndexCache; fingerprint: string }): Promise<BuildCacheResult> {
  const started = performance.now();
  const snapshot = await readDocsSnapshot(options.repoRoot, options.fingerprint);
  const elapsed = (): number => Math.round(performance.now() - started);
  if (await options.cache.has(snapshot.key)) return { key: snapshot.key, reused: true, ms: elapsed() };

  const index = buildDocsIndex({
    files: snapshot.files,
    commit: await git(options.repoRoot, 'rev-parse', 'HEAD'),
    siteOrigin: CACHE_SITE_ORIGIN,
    generatedAt: new Date().toISOString(),
  });
  const { manifest, files } = packIndex(index, { budget: LOCAL_PACK_BUDGET });
  await options.cache.write(snapshot.key, files);
  return { key: snapshot.key, reused: false, ms: elapsed(), pageCount: manifest.pageCount, sectionCount: manifest.sectionCount };
}
