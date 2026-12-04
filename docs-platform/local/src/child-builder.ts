import { spawn } from 'node:child_process';
import { join } from 'node:path';

import type { BuildCacheResult } from './build-cache.ts';
import { LOCAL_WORKSPACE_ROOT } from './repo.ts';

export type CacheBuilder = (repoRoot: string, cacheDir: string, signal: AbortSignal) => Promise<BuildCacheResult>;

export const BUILD_CACHE_BIN = join(LOCAL_WORKSPACE_ROOT, 'bin', 'build-docs-cache.mjs');

// A separate process keeps the 6-14 s Markdown parse off the server's event loop. Its stderr is
// inherited (log lines); its stdout is piped, never inherited, because ours carries the MCP stream.
export const childCacheBuilder: CacheBuilder = (repoRoot, cacheDir, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUILD_CACHE_BIN, '--repo', repoRoot, '--cache-dir', cacheDir], {
      stdio: ['ignore', 'pipe', 'inherit'],
      signal,
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const result = code === 0 ? parseBuildResult(stdout) : undefined;
      if (result) resolve(result);
      else reject(new Error(`docs index build exited with code ${String(code)}`));
    });
  });

export function parseBuildResult(stdout: string): BuildCacheResult | undefined {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const value: unknown = JSON.parse(line);
    return isBuildCacheResult(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isBuildCacheResult(value: unknown): value is BuildCacheResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'key' in value &&
    typeof value.key === 'string' &&
    'reused' in value &&
    typeof value.reused === 'boolean' &&
    'ms' in value &&
    typeof value.ms === 'number'
  );
}
