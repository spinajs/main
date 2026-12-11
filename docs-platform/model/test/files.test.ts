import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { listDocFiles, listPackageFolders } from '../src/files.ts';

const run = promisify(execFile);
const sandboxes: string[] = [];

async function sandboxRepo(files: Record<string, string>, add: string[], forceAdd: string[] = []): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ds-model-files-'));
  sandboxes.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await run('git', ['init', '-q'], { cwd: root });
  if (add.length > 0) await run('git', ['add', '--', ...add], { cwd: root });
  if (forceAdd.length > 0) await run('git', ['add', '-f', '--', ...forceAdd], { cwd: root });
  return root;
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('listDocFiles', () => {
  it('lists tracked Markdown under docs/ relative to docs/, sorted', async () => {
    const root = await sandboxRepo(
      { 'docs/README.md': '# R', 'docs/di/01-a.md': '# A', 'docs/di/README.md': '# D', 'docs/di/notes.txt': 'x', 'README.md': '# Root' },
      ['docs', 'README.md'],
    );
    expect(await listDocFiles(root)).toEqual(['README.md', 'di/01-a.md', 'di/README.md']);
  });

  it('never returns untracked files, superpowers/ or plans/ included', async () => {
    const root = await sandboxRepo(
      { 'docs/README.md': '# R', 'docs/di/draft.md': '# Draft', 'docs/superpowers/plans/p.md': '# P', 'docs/plans/q.md': '# Q' },
      ['docs/README.md'],
    );
    expect(await listDocFiles(root)).toEqual(['README.md']);
  });

  it('drops superpowers/ and plans/ even when someone force-tracked them', async () => {
    const root = await sandboxRepo(
      { 'docs/README.md': '# R', 'docs/superpowers/plans/p.md': '# P', 'docs/plans/q.md': '# Q' },
      ['docs/README.md'],
      ['docs/superpowers/plans/p.md', 'docs/plans/q.md'],
    );
    expect(await listDocFiles(root)).toEqual(['README.md']);
  });

  it('reads this repository without private folders (read-only smoke test)', async () => {
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const files = await listDocFiles(repoRoot);
    expect(files).toContain('README.md');
    expect(files).toContain('upgrading/4.0.md');
    expect(files.filter((file) => file.startsWith('superpowers/') || file.startsWith('plans/'))).toEqual([]);
  });
});

describe('listPackageFolders', () => {
  it('lists the package folders that track a package.json', async () => {
    const root = await sandboxRepo(
      {
        'packages/alpha/package.json': '{}\n',
        'packages/beta/README.md': '# beta\n',
        'packages/gamma/package.json': '{}\n',
        'packages/delta/test/fixture/package.json': '{}\n',
      },
      ['packages/alpha', 'packages/beta', 'packages/delta'],
    );
    expect(await listPackageFolders(root)).toEqual(new Set(['alpha']));
  });
});
