import { readdir, readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const BUILTINS = new Set(builtinModules);
const HOST_ONLY: readonly RegExp[] = [
  /^node:/,
  /^cloudflare:/,
  /^@modelcontextprotocol\/server\/stdio$/,
  /^@modelcontextprotocol\/node$/,
  /^@hono\//,
  /^tsx(\/|$)/,
  /^wrangler$/,
  /^@docs-platform\/(local|mcp)(\/|$)/,
  /^@docs-platform\/model\/(files|build-index)$/,
];
const STATIC_IMPORT = /(?:^|\n)\s*(?:import|export)(\s+type)?\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const HOST_GLOBAL = /\b(process\.|Buffer\.|require\(|__dirname|__filename|setImmediate\()/g;

function isHostOnly(specifier: string): boolean {
  return BUILTINS.has(specifier) || HOST_ONLY.some((pattern) => pattern.test(specifier));
}

function hostOnlyImports(source: string): string[] {
  const found: string[] = [];
  for (const [, typeOnly, specifier = ''] of source.matchAll(STATIC_IMPORT)) {
    if (typeOnly === undefined && isHostOnly(specifier)) found.push(specifier);
  }
  for (const [, specifier = ''] of source.matchAll(DYNAMIC_IMPORT)) {
    if (isHostOnly(specifier)) found.push(specifier);
  }
  return found;
}

function hostGlobals(source: string): string[] {
  return [...source.matchAll(HOST_GLOBAL)].map(([text]) => text);
}

async function sourceFiles(): Promise<string[]> {
  const entries = await readdir(SRC, { recursive: true });
  return entries.filter((entry) => entry.endsWith('.ts')).map((entry) => join(SRC, entry));
}

describe('runtime neutrality of core/src', () => {
  it('detects Node and Workers imports but allows type-only ones', () => {
    const sample = [
      "import { readFile } from 'node:fs/promises';",
      "import path from 'path';",
      "import { env } from 'cloudflare:workers';",
      "import { serveStdio } from '@modelcontextprotocol/server/stdio';",
      "import type { DocsIndex } from '@docs-platform/model/build-index';",
      "import { McpServer } from '@modelcontextprotocol/server';",
      "const lazy = await import('node:crypto');",
    ].join('\n');
    expect(hostOnlyImports(sample)).toEqual(['node:fs/promises', 'path', 'cloudflare:workers', '@modelcontextprotocol/server/stdio', 'node:crypto']);
    expect(hostGlobals('const a = process.env.X; Buffer.from(a); const b = "a process";')).toEqual(['process.', 'Buffer.']);
  });

  it('finds no host-only import or global in any core source file', async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles()) {
      const source = await readFile(file, 'utf8');
      for (const hit of [...hostOnlyImports(source), ...hostGlobals(source)]) offenders.push(`${file}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  });
});
