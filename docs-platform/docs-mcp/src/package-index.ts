import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packIndex, type PackBudget } from '@docs-platform/core/pack';
import { PRIVATE_DOC_FOLDERS, type DocsIndex } from '@docs-platform/model/build-index';

const MIB = 1024 * 1024;

// About twice the December 2026 corpus (14 MiB pages, 6.3 MiB search), keeping the npm tarball near 5 MiB.
export const PACKAGE_PACK_BUDGET: PackBudget = { pagesBytes: 28 * MIB, searchBytes: 14 * MIB };

export function packageIndexFiles(
  index: DocsIndex,
  budget: PackBudget = PACKAGE_PACK_BUDGET,
): {
  files: ReadonlyMap<string, string>;
  pageCount: number;
  sectionCount: number;
} {
  // The builder already refuses private files; this re-check guards whatever index reaches a public tarball.
  const leaked = index.pages.find((page) => PRIVATE_DOC_FOLDERS.some((folder) => page.sourcePath.startsWith(folder)));
  if (leaked) throw new Error(`refusing to publish the private docs file "${leaked.sourcePath}"`);
  const { manifest, files } = packIndex(index, { budget });
  return { files, pageCount: manifest.pageCount, sectionCount: manifest.sectionCount };
}

export async function writePackageIndex(outDir: string, files: ReadonlyMap<string, string>): Promise<void> {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  for (const [name, content] of files) await writeFile(join(outDir, name), content);
}
