import { PACKAGE_PACK_BUDGET } from './package-index.ts';

const MIB = 1024 * 1024;

export interface PackFile {
  path: string;
  size: number;
}

export interface PackResultJson {
  filename: string;
  size: number;
  unpackedSize: number;
  files: PackFile[];
}

// dist/ is about 2.8 MiB unminified; the rest is the index, which PACKAGE_PACK_BUDGET caps.
const DIST_ALLOWANCE = 6 * MIB;

// 2026-12-09 (1,248 pages): 6.6 MiB packed, 27.4 MiB unpacked; the tarball is about a quarter of the unpacked size.
export const PACK_BUDGET = {
  tarballBytes: 12 * MIB,
  unpackedBytes: PACKAGE_PACK_BUDGET.pagesBytes + PACKAGE_PACK_BUDGET.searchBytes + DIST_ALLOWANCE,
};

const ALLOWED = [
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^bin\/spinajs-docs-mcp\.mjs$/,
  /^dist\/(main|worker-entry)\.js$/,
  /^index\/[\w.-]+\.json$/,
];
const PRIVATE = /superpowers|(^|\/)plans\//;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parsePackJson(text: string): PackResultJson {
  const value: unknown = JSON.parse(text);
  const entry: unknown = Array.isArray(value) && value.length === 1 ? value[0] : undefined;
  if (
    !isRecord(entry) ||
    typeof entry['filename'] !== 'string' ||
    typeof entry['size'] !== 'number' ||
    typeof entry['unpackedSize'] !== 'number' ||
    !Array.isArray(entry['files'])
  ) {
    throw new Error('unexpected output from npm pack --json');
  }
  const files: PackFile[] = [];
  for (const file of entry['files']) {
    if (isRecord(file) && typeof file['path'] === 'string' && typeof file['size'] === 'number') files.push({ path: file['path'], size: file['size'] });
  }
  return { filename: entry['filename'], size: entry['size'], unpackedSize: entry['unpackedSize'], files };
}

export function checkPackResult(pack: PackResultJson, budget = PACK_BUDGET): string[] {
  const problems: string[] = [];
  if (pack.size > budget.tarballBytes) problems.push(`tarball is ${String(pack.size)} bytes, budget ${String(budget.tarballBytes)}`);
  if (pack.unpackedSize > budget.unpackedBytes) problems.push(`unpacked size is ${String(pack.unpackedSize)} bytes, budget ${String(budget.unpackedBytes)}`);
  for (const file of pack.files) {
    if (PRIVATE.test(file.path)) problems.push(`private path in the tarball: ${file.path}`);
    else if (!ALLOWED.some((pattern) => pattern.test(file.path))) problems.push(`unexpected file in the tarball: ${file.path}`);
  }
  return problems;
}
