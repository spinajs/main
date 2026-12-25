import { spawnSync } from 'node:child_process';
import { PACKAGE_MANAGERS } from './options.js';
import type { PackageManager } from './options.js';

/** Runs a command and returns its exit status; null when it could not start. */
export type Runner = (command: string, args: string[], options: { cwd: string; quiet?: boolean }) => number | null;

export const spawnRunner: Runner = (command, args, { cwd, quiet }) => {
  const stdio = quiet ? 'ignore' : 'inherit';
  // npm, pnpm and yarn are .cmd shims on Windows, which only a shell starts; git is a real executable.
  if (process.platform === 'win32' && PACKAGE_MANAGERS.some((pm) => pm === command)) {
    return spawnSync([command, ...args].join(' '), { cwd, stdio, shell: true }).status;
  }
  return spawnSync(command, args, { cwd, stdio }).status;
};

export function install(root: string, pm: PackageManager, run: Runner = spawnRunner): boolean {
  return run(pm, pm === 'yarn' ? [] : ['install'], { cwd: root }) === 0;
}

export type GitResult = 'committed' | 'initialized' | 'skipped' | 'failed';

export function initGit(root: string, run: Runner = spawnRunner): GitResult {
  if (run('git', ['--version'], { cwd: root, quiet: true }) !== 0) return 'skipped';
  if (run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, quiet: true }) === 0) return 'skipped';
  if (run('git', ['init', '-q'], { cwd: root }) !== 0) return 'failed';
  if (run('git', ['add', '-A'], { cwd: root, quiet: true }) !== 0) return 'initialized';
  return run('git', ['commit', '-q', '-m', 'Initial commit from create-spinajs'], { cwd: root, quiet: true }) === 0 ? 'committed' : 'initialized';
}
