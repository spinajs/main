import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDocsTree } from '../src/content/tree.ts';

const run = promisify(execFile);
const sandboxes: string[] = [];

async function repoWith(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ds-site-tree-'));
  sandboxes.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await run('git', ['init', '-q'], { cwd: root });
  await run('git', ['add', '--', 'docs'], { cwd: root });
  return root;
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('loadDocsTree', () => {
  it('describes every tracked page and keeps its Markdown verbatim', async () => {
    const root = await repoWith({ 'docs/README.md': '# Home\r\n', 'docs/di/01-a.md': '# A\n\nBody.\n' });
    const pages = await loadDocsTree(root);
    expect(pages.map((page) => [page.id, page.title, page.markdown])).toEqual([
      ['index', 'Home', '# Home\r\n'],
      ['di/01-a', 'A', '# A\n\nBody.\n'],
    ]);
    expect(pages[1]?.absolutePath).toBe(join(root, 'docs', 'di/01-a.md'));
  });

  it('fails when two files map to the same page id', async () => {
    const root = await repoWith({ 'docs/README.md': '# Home\n', 'docs/index.md': '# Index\n' });
    await expect(loadDocsTree(root)).rejects.toThrow('map to the same page id "index"');
  });
});
