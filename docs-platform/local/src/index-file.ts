import { readFile } from 'node:fs/promises';

import { inMemoryPackedSource, isDocsIndex, packIndex } from '@docs-platform/core/pack';
import { loadPackedDocs, type LoadedDocs, type ManifestOverrides } from '@docs-platform/core/store';
import { PRIVATE_DOC_FOLDERS } from '@docs-platform/model/build-index';

import { LOCAL_PACK_BUDGET } from './build-cache.ts';

export async function loadIndexFile(path: string, overrides: ManifestOverrides): Promise<LoadedDocs> {
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!isDocsIndex(parsed)) {
    throw new Error(`${path} is not a version 1 docs index; build one with "node docs-platform/model/bin/build-index.mjs --repo . --out <file>"`);
  }
  const leaked = parsed.pages.find((page) => PRIVATE_DOC_FOLDERS.some((folder) => page.sourcePath.startsWith(folder)));
  if (leaked) throw new Error(`${path} contains the private docs file "${leaked.sourcePath}"; rebuild it from the tracked docs`);
  const { files } = packIndex(parsed, { budget: LOCAL_PACK_BUDGET });
  return loadPackedDocs(inMemoryPackedSource(files), overrides);
}
