import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { buildDocsCache } from './build-cache.ts';
import { builderFingerprint } from './content-key.ts';
import { DEFAULT_CACHE_DIR, IndexCache } from './index-cache.ts';
import type { Logger } from './log.ts';
import { DEFAULT_REPO_ROOT } from './repo.ts';

export const BUILD_CACHE_USAGE = 'usage: build-docs-cache.mjs [--repo <root>] [--cache-dir <dir>]';

function parseBuildArgs(argv: string[]): { repo: string; cacheDir: string } | undefined {
  try {
    const { values } = parseArgs({ args: argv, options: { repo: { type: 'string' }, 'cache-dir': { type: 'string' } }, strict: true });
    return { repo: resolve(values.repo ?? DEFAULT_REPO_ROOT), cacheDir: resolve(values['cache-dir'] ?? DEFAULT_CACHE_DIR) };
  } catch {
    return undefined;
  }
}

export async function runBuildCacheCli(argv: string[], io: { log: Logger; stdout(line: string): void }): Promise<number> {
  const args = parseBuildArgs(argv);
  if (!args) {
    io.log.error(BUILD_CACHE_USAGE);
    return 2;
  }
  try {
    const result = await buildDocsCache({ repoRoot: args.repo, cache: new IndexCache(args.cacheDir), fingerprint: await builderFingerprint() });
    io.log.info(
      result.reused
        ? `docs index cache ${result.key} is current`
        : `built docs index cache ${result.key}: ${String(result.pageCount)} pages, ${String(result.sectionCount)} sections in ${String(result.ms)} ms`,
    );
    io.stdout(JSON.stringify(result));
    return 0;
  } catch (error) {
    io.log.error('docs index build failed', error);
    return 1;
  }
}
