import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJson(path: string): Promise<unknown> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  return value;
}

/** The version changesets gives the whole fixed @spinajs/* group; the docs package is stamped with it. */
export async function readFrameworkVersion(repoRoot: string): Promise<string> {
  const config = await readJson(join(repoRoot, '.changeset', 'config.json'));
  const ignoreList: unknown[] = isRecord(config) && Array.isArray(config['ignore']) ? config['ignore'] : [];
  const ignored = new Set(ignoreList.filter((name): name is string => typeof name === 'string'));
  const byVersion = new Map<string, string[]>();
  for (const entry of await readdir(join(repoRoot, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = await readJson(join(repoRoot, 'packages', entry.name, 'package.json')).catch(() => undefined);
    if (!isRecord(manifest)) continue;
    const { name, version } = manifest;
    if (typeof name !== 'string' || typeof version !== 'string') continue;
    if (!name.startsWith('@spinajs/') || manifest['private'] === true || ignored.has(name)) continue;
    byVersion.set(version, [...(byVersion.get(version) ?? []), name]);
  }
  const versions = [...byVersion.keys()];
  const only = versions[0];
  if (versions.length !== 1 || only === undefined) {
    const found = [...byVersion].map(([version, names]) => `${version} (${names.sort().join(', ')})`).join('; ');
    throw new Error(`the fixed @spinajs/* group must share one version; found ${found === '' ? 'none' : found}`);
  }
  return only;
}
