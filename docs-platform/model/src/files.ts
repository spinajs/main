import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Untracked by the docs/ allowlist; dropped again here in case a file was force-added. */
export const PRIVATE_DOC_DIRS: readonly string[] = ['superpowers', 'plans'];

const DOCS_PREFIX = 'docs/';

export async function listDocFiles(repoRoot: string): Promise<string[]> {
  const { stdout } = await run('git', ['ls-files', '-z', '--', 'docs/**/*.md', 'docs/*.md'], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  const files = new Set<string>();
  for (const path of stdout.split('\0')) {
    if (!path.startsWith(DOCS_PREFIX)) continue;
    const relative = path.slice(DOCS_PREFIX.length);
    if (!PRIVATE_DOC_DIRS.includes(relative.split('/')[0] ?? '')) files.add(relative);
  }
  return [...files].sort();
}

export async function listPackageFolders(repoRoot: string): Promise<Set<string>> {
  const { stdout } = await run('git', ['ls-files', '-z', '--', 'packages/*/package.json'], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });
  const folders = new Set<string>();
  for (const path of stdout.split('\0')) {
    const [root, folder, file] = path.split('/');
    if (root === 'packages' && folder !== undefined && file === 'package.json') folders.add(folder);
  }
  return folders;
}
