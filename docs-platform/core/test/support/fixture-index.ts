import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDocsIndex, type DocsIndex, type SourceFile } from '@docs-platform/model/build-index';

import { packIndex } from '../../src/pack/pack-index.ts';
import { inMemoryPackedSource } from '../../src/pack/packed-source.ts';
import { loadPackedDocs } from '../../src/store/load.ts';
import type { LoadedDocs } from '../../src/store/memory-store.ts';

export const FIXTURE_DOCS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'docs');
export const FIXTURE_COMMIT = 'fixture0000000000000000000000000000000000';
export const FIXTURE_SITE_ORIGIN = 'https://docs.example.com';
export const FIXTURE_GENERATED_AT = '2026-01-01T00:00:00.000Z';
export const FIXTURE_PAGE_COUNT = 9;

export async function readFixtureDocs(): Promise<SourceFile[]> {
  const entries = await readdir(FIXTURE_DOCS_DIR, { recursive: true });
  const markdownFiles = entries.map((entry) => entry.replaceAll('\\', '/')).filter((entry) => entry.endsWith('.md')).sort();
  return Promise.all(
    markdownFiles.map(async (sourcePath) => ({ sourcePath, markdown: await readFile(join(FIXTURE_DOCS_DIR, sourcePath), 'utf8') })),
  );
}

export async function fixtureIndex(): Promise<DocsIndex> {
  return buildDocsIndex({
    files: await readFixtureDocs(),
    commit: FIXTURE_COMMIT,
    siteOrigin: FIXTURE_SITE_ORIGIN,
    generatedAt: FIXTURE_GENERATED_AT,
  });
}

export async function fixtureDocs(): Promise<LoadedDocs> {
  const { files } = packIndex(await fixtureIndex());
  return loadPackedDocs(inMemoryPackedSource(files));
}
