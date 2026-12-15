import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { packIndex } from '@docs-platform/core/pack';
import { fixtureIndex } from '@docs-platform/core/testing';

import { LOCAL_PACK_BUDGET } from '../../src/build-cache.ts';

export const PACKAGE_TEST_BIN = resolve(dirname(fileURLToPath(import.meta.url)), 'package-bin.mjs');

export async function writePackedFixture(dir: string): Promise<void> {
  const { files } = packIndex(await fixtureIndex(), { budget: LOCAL_PACK_BUDGET });
  await mkdir(dir, { recursive: true });
  for (const [name, content] of files) await writeFile(join(dir, name), content);
}
