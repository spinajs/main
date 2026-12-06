import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describeDocFile, type DocFileInfo } from '@docs-platform/model/content-rules';
import { listDocFiles } from '@docs-platform/model/files';

export interface DocSource extends DocFileInfo {
  markdown: string;
  absolutePath: string;
}

export async function loadDocsTree(repoRoot: string): Promise<DocSource[]> {
  const files = await listDocFiles(repoRoot);
  const pages = await Promise.all(
    files.map(async (sourcePath) => {
      const absolutePath = join(repoRoot, 'docs', sourcePath);
      const markdown = await readFile(absolutePath, 'utf8');
      return { ...describeDocFile(sourcePath, markdown), markdown, absolutePath };
    }),
  );
  assertUniqueIds(pages);
  return pages;
}

function assertUniqueIds(pages: readonly DocFileInfo[]): void {
  const seen = new Map<string, string>();
  for (const page of pages) {
    const other = seen.get(page.id);
    if (other !== undefined) throw new Error(`docs/${other} and docs/${page.sourcePath} map to the same page id "${page.id}"`);
    seen.set(page.id, page.sourcePath);
  }
}
