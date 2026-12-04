import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PackedFileSource } from '@docs-platform/core/pack';

import { KEY_PATTERN } from './content-key.ts';
import { LOCAL_WORKSPACE_ROOT } from './repo.ts';

// Ignored by the `.cache/` rule in docs-platform/.gitignore.
export const DEFAULT_CACHE_DIR = join(LOCAL_WORKSPACE_ROOT, '.cache', 'index');

const TEMP_MARK = '.tmp-';
const STALE_TEMP_MS = 60 * 60 * 1000;
const FILE_NAME = /^[\w.-]+\.json$/;

export class IndexCache {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async has(key: string): Promise<boolean> {
    const dir = this.keyDir(key);
    return stat(join(dir, 'manifest.json')).then(
      () => true,
      () => false,
    );
  }

  source(key: string): PackedFileSource {
    const dir = this.keyDir(key);
    return async (path) => {
      if (!FILE_NAME.test(path) || path.startsWith('.')) throw new Error(`Invalid packed file name "${path}"`);
      return readFile(join(dir, path), 'utf8');
    };
  }

  async write(key: string, files: ReadonlyMap<string, string>): Promise<string> {
    const target = this.keyDir(key);
    const temp = join(this.dir, `${key}${TEMP_MARK}${String(process.pid)}-${String(Date.now())}`);
    await mkdir(temp, { recursive: true });
    for (const [name, content] of files) await writeFile(join(temp, name), content);
    try {
      await rename(temp, target);
    } catch (error) {
      // Another server process finished the same key first; both copies hold the same bytes.
      if (await this.has(key)) {
        await rm(temp, { recursive: true, force: true });
        return target;
      }
      throw error;
    }
    return target;
  }

  async prune(keep: string): Promise<void> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    const now = Date.now();
    const keys: { name: string; mtimeMs: number }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const { mtimeMs } = await stat(join(this.dir, entry.name));
      if (entry.name.includes(TEMP_MARK)) {
        if (now - mtimeMs > STALE_TEMP_MS) await rm(join(this.dir, entry.name), { recursive: true, force: true });
      } else if (KEY_PATTERN.test(entry.name) && entry.name !== keep) {
        keys.push({ name: entry.name, mtimeMs });
      }
    }
    const stale = keys.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(1);
    await Promise.all(stale.map((entry) => rm(join(this.dir, entry.name), { recursive: true, force: true })));
  }

  private keyDir(key: string): string {
    if (!KEY_PATTERN.test(key)) throw new Error(`Invalid docs index cache key "${key}"`);
    return join(this.dir, key);
  }
}
