import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

async function versionOf(file: string): Promise<string | undefined> {
  try {
    const version = (JSON.parse(await readFile(file, 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

async function scopeIn(dir: string): Promise<Record<string, string>> {
  const scope = join(dir, 'node_modules', '@spinajs');
  const names = await readdir(scope).catch(() => [] as string[]);
  const found: Record<string, string> = {};
  for (const name of names) {
    const version = await versionOf(join(scope, name, 'package.json'));
    if (version !== undefined) found[`@spinajs/${name}`] = version;
  }
  return found;
}

/** Versions of the `@spinajs` packages visible from `cwd`; no other scope is read. */
export async function spinajsPackages(cwd: string, root?: string): Promise<Record<string, string>> {
  const stop = root === undefined ? undefined : resolve(root);
  const merged: Record<string, string> = {};
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const [name, version] of Object.entries(await scopeIn(dir))) merged[name] ??= version;
    if (dir === stop || dirname(dir) === dir) break;
  }
  return Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
}
