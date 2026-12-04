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
