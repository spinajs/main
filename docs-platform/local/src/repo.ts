import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const LOCAL_WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_REPO_ROOT = resolve(LOCAL_WORKSPACE_ROOT, '..', '..');

export interface RepoInfo {
  root: string;
  head: string;
  /** Branch name, or the commit on a detached head; used in GitHub links. */
  ref: string;
  webUrl: string | undefined;
}

export async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  return stdout.trim();
}

export async function readRepoInfo(start: string, repoUrl?: string): Promise<RepoInfo> {
  const root = resolve(await git(start, 'rev-parse', '--show-toplevel'));
  const head = await git(root, 'rev-parse', 'HEAD');
  const branch = await git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  const remote = repoUrl ?? (await git(root, 'remote', 'get-url', 'origin').catch(() => ''));
  return { root, head, ref: branch === 'HEAD' ? head : branch, webUrl: toWebUrl(remote) };
}

const SCP_REMOTE = /^[\w.-]+@([\w.-]+):(.+)$/;

export function toWebUrl(remote: string): string | undefined {
  const trimmed = remote.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  if (trimmed === '') return undefined;
  const scp = SCP_REMOTE.exec(trimmed);
  if (scp) {
    const [, host = '', path = ''] = scp;
    return `https://${host}/${path}`;
  }
  try {
    const url = new URL(trimmed);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return undefined;
    return `https://${url.hostname}${url.pathname}`;
  } catch {
    return undefined;
  }
}

export async function gitIndexPath(root: string): Promise<string> {
  return resolve(root, await git(root, 'rev-parse', '--git-path', 'index'));
}
