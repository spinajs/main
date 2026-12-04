import { readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export interface AssetLimits {
  maxFiles: number;
  maxFileBytes: number;
}

// https://developers.cloudflare.com/workers/platform/limits/ (static assets), checked 2026-12-03.
export const PLAN_LIMITS = {
  free: { maxFiles: 20_000, maxFileBytes: 25 * 1024 * 1024 },
  paid: { maxFiles: 100_000, maxFileBytes: 25 * 1024 * 1024 },
} as const satisfies Record<string, AssetLimits>;

export interface AssetReport {
  fileCount: number;
  totalBytes: number;
  oversized: string[];
  filesByTopFolder: Record<string, number>;
}

export async function measureAssets(distDir: string, limits: AssetLimits): Promise<AssetReport> {
  const report: AssetReport = { fileCount: 0, totalBytes: 0, oversized: [], filesByTopFolder: {} };
  for (const entry of await readdir(distDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const { size } = await stat(path);
    const rel = relative(distDir, path).split(sep).join("/");
    const slash = rel.indexOf("/");
    const top = slash < 0 ? "(root)" : rel.slice(0, slash);
    report.fileCount += 1;
    report.totalBytes += size;
    report.filesByTopFolder[top] = (report.filesByTopFolder[top] ?? 0) + 1;
    if (size > limits.maxFileBytes) report.oversized.push(rel);
  }
  return report;
}

export function checkBudget(
  report: AssetReport,
  limits: AssetLimits,
  warnRatio = 0.75,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (report.fileCount > limits.maxFiles) {
    errors.push(`${report.fileCount} files exceed the limit of ${limits.maxFiles} per Worker version`);
  } else if (report.fileCount > limits.maxFiles * warnRatio) {
    warnings.push(
      `${report.fileCount} files use more than ${Math.round(warnRatio * 100)}% of the ${limits.maxFiles} file limit`,
    );
  }
  for (const path of report.oversized) errors.push(`${path} is larger than ${limits.maxFileBytes} bytes`);
  return { errors, warnings };
}
