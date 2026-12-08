import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { readDocSources, type SourceFile } from '@docs-platform/model/build-index';

// Bump when the cache layout changes in a way the builder fingerprint cannot see.
export const INDEX_CACHE_VERSION = 1;
export const KEY_PATTERN = /^[0-9a-f]{32}$/;

export interface DocsSnapshot {
  key: string;
  files: SourceFile[];
}

export async function readDocsSnapshot(repoRoot: string, fingerprint: string): Promise<DocsSnapshot> {
  const files = await readDocSources(repoRoot);
  const hash = createHash('sha256').update(`v${String(INDEX_CACHE_VERSION)}\0${fingerprint}\0`);
  for (const file of files) hash.update(file.sourcePath).update('\0').update(file.markdown).update('\0');
  return { key: hash.digest('hex').slice(0, 32), files };
}

const resolveModule = createRequire(import.meta.url).resolve;

// A cache built by older parsing or packing code must not be served after that code changes.
export async function builderFingerprint(): Promise<string> {
  const corePack = dirname(resolveModule('@docs-platform/core/pack'));
  const dirs = [dirname(resolveModule('@docs-platform/model/build-index')), corePack, join(corePack, '..', 'text')];
  const hash = createHash('sha256');
  for (const dir of dirs) {
    const names = (await readdir(dir)).filter((name) => name.endsWith('.ts')).sort();
    for (const name of names) hash.update(name).update('\0').update(await readFile(join(dir, name))).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}
