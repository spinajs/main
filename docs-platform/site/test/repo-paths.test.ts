import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { listTrackedPaths } from '../src/content/repo-paths.ts';

const git = promisify(execFile);

describe('listTrackedPaths', () => {
  it('returns tracked files and their folders, not untracked files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ds-site-paths-'));
    try {
      await mkdir(join(root, 'packages/a/src'), { recursive: true });
      await writeFile(join(root, 'packages/a/src/index.ts'), 'x');
      await writeFile(join(root, 'untracked.ts'), 'x');
      await git('git', ['init', '-q'], { cwd: root });
      await git('git', ['add', 'packages'], { cwd: root });
      expect([...(await listTrackedPaths(root))].sort()).toEqual(['packages', 'packages/a', 'packages/a/src', 'packages/a/src/index.ts']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
