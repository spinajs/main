import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface TempRepo {
  root: string;
  git(...args: string[]): string;
  write(path: string, content: string): Promise<void>;
  dispose(): Promise<void>;
}

export async function createTempRepo(): Promise<TempRepo> {
  const root = await mkdtemp(join(tmpdir(), 'dm-build-index-'));
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=docs-test', '-c', 'user.email=docs-test@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  git('init', '--quiet');
  return {
    root,
    git,
    async write(path, content) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    async dispose() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
