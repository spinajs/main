import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { FIXTURE_DOCS_DIR } from '@docs-platform/core/testing';

export const PRIVATE_WORD = 'zebrafishprivate';
export const UNTRACKED_WORD = 'untrackeddraftword';

export interface FixtureRepo {
  root: string;
  git(...args: string[]): string;
  write(path: string, content: string): Promise<void>;
  dispose(): Promise<void>;
}

/** A git repository in a temp folder: the core fixture pages tracked, private and draft pages on disk only. */
export async function createFixtureRepo(): Promise<FixtureRepo> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dl-repo-')));
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=docs-test', '-c', 'user.email=docs-test@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  const write = async (path: string, content: string): Promise<void> => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };

  git('init', '--quiet', '--initial-branch=main');
  await cp(FIXTURE_DOCS_DIR, join(root, 'docs'), { recursive: true });
  await write('.gitignore', 'docs/superpowers/\ndocs/plans/\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'docs');
  git('remote', 'add', 'origin', 'git@github.com:acme/docs.git');
  await write('docs/superpowers/plans/secret.md', `# Secret plan\n\n${PRIVATE_WORD}\n`);
  await write('docs/plans/roadmap.md', `# Roadmap\n\n${PRIVATE_WORD}\n`);
  await write('docs/di/90-draft.md', `# Draft\n\n${UNTRACKED_WORD}\n`);

  return { root, git, write, dispose: () => rm(root, { recursive: true, force: true }) };
}
