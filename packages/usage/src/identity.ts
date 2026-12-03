import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type GitRunner = (cwd: string) => Promise<string | undefined>;

const SCP_REMOTE = /^[^@/\s]+@([^:/\s]+):(.+)$/;

/** `host/org/repo` for a git remote URL; undefined for a local path or anything that is not a URL. */
export function normalizeRemote(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed === '') return undefined;
  let host: string;
  let path: string;
  const scp = SCP_REMOTE.exec(trimmed);
  if (scp) {
    host = scp[1];
    path = scp[2];
  } else {
    try {
      const parsed = new URL(trimmed);
      host = parsed.hostname;
      path = parsed.pathname;
    } catch {
      return undefined;
    }
  }
  path = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '');
  if (host === '' || path === '') return undefined;
  return `${host.toLowerCase()}/${path}`;
}

export const gitOriginUrl: GitRunner = (cwd) =>
  new Promise((resolve) => {
    execFile('git', ['config', '--get', 'remote.origin.url'], { cwd, timeout: 1000, windowsHide: true }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim());
    });
  });

/** The name in the first package.json found walking up from `cwd`; the first one ends the search, named or not. */
export async function nearestPackageName(cwd: string): Promise<string | undefined> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const text = await readFile(join(dir, 'package.json'), 'utf8').catch(() => undefined);
    if (text !== undefined) {
      try {
        const name = (JSON.parse(text) as { name?: unknown }).name;
        return typeof name === 'string' && name !== '' ? name : undefined;
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** `salt` (a secret that never leaves the machine) applies to the path fallback only, so a user name in the path cannot be recovered from the id; remote and package ids must match across machines. */
export async function projectId(cwd: string, git: GitRunner = gitOriginUrl, salt?: string): Promise<string> {
  const remote = normalizeRemote((await git(cwd)) ?? '');
  const name = remote === undefined ? await nearestPackageName(cwd) : undefined;
  const path = salt === undefined ? `path:${cwd}` : `path:${salt}:${cwd}`;
  const key = remote !== undefined ? `remote:${remote}` : name !== undefined ? `package:${name}` : path;
  return createHash('sha256').update(`spinajs:${key}`).digest('hex');
}
