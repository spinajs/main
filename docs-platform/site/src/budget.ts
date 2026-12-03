import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface DistSummary {
  files: number;
  bytes: number;
  largest: { path: string; bytes: number } | undefined;
  byArea: Record<string, { files: number; bytes: number }>;
}

/** Cloudflare static assets: https://developers.cloudflare.com/workers/platform/limits/ (Free plan file count). */
export const CLOUDFLARE_LIMITS = { maxFiles: 20_000, maxFileBytes: 25 * 1024 * 1024 } as const;

export const SOFT_LIMITS = { maxSeconds: 600, maxBytes: 500 * 1024 * 1024 } as const;

export function areaOf(path: string): string {
  if (path.startsWith('pagefind/')) return 'pagefind';
  if (path.startsWith('_astro/')) return 'assets';
  if (path.startsWith('_llms-txt/') || /^llms(-full|-small)?\.txt$/.test(path)) return 'llms';
  if (path.endsWith('.html')) return 'html';
  if (path.endsWith('.md')) return 'markdown';
  return 'other';
}

export async function summarizeDist(dir: string): Promise<DistSummary> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const summary: DistSummary = { files: 0, bytes: 0, largest: undefined, byArea: {} };
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const absolute = join(entry.parentPath, entry.name);
    const path = absolute.slice(dir.length + 1).split('\\').join('/');
    const { size } = await stat(absolute);
    const area = (summary.byArea[areaOf(path)] ??= { files: 0, bytes: 0 });
    area.files += 1;
    area.bytes += size;
    summary.files += 1;
    summary.bytes += size;
    if (summary.largest === undefined || size > summary.largest.bytes) summary.largest = { path, bytes: size };
  }
  return summary;
}

export function limitBreaches(summary: DistSummary): string[] {
  const breaches: string[] = [];
  if (summary.files > CLOUDFLARE_LIMITS.maxFiles) breaches.push(`${summary.files} files exceed ${CLOUDFLARE_LIMITS.maxFiles}`);
  if (summary.largest !== undefined && summary.largest.bytes > CLOUDFLARE_LIMITS.maxFileBytes) {
    breaches.push(`${summary.largest.path} is ${summary.largest.bytes} bytes, over ${CLOUDFLARE_LIMITS.maxFileBytes}`);
  }
  return breaches;
}

export function softWarnings(summary: DistSummary, seconds: number): string[] {
  const warnings: string[] = [];
  if (seconds > SOFT_LIMITS.maxSeconds) warnings.push(`build took ${seconds} s, over ${SOFT_LIMITS.maxSeconds} s`);
  if (summary.bytes > SOFT_LIMITS.maxBytes) warnings.push(`dist is ${summary.bytes} bytes, over ${SOFT_LIMITS.maxBytes}`);
  return warnings;
}
