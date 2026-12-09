import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { BUNDLE_EXTERNALS } from './bundle.ts';

export const PUBLISHED_NAME = '@spinajs/docs-mcp';
const BUILT = ['bin', 'dist', 'index'] as const;

export function publishedManifest(version: string, dependencies: Readonly<Record<string, string>>): Record<string, unknown> {
  const runtime = Object.fromEntries(Object.entries(dependencies).filter(([name]) => BUNDLE_EXTERNALS.includes(name)));
  return {
    name: PUBLISHED_NAME,
    version,
    description: 'SpinaJS documentation as an MCP server for AI coding agents (Claude Code, VS Code, Cursor): search, pages, sections, Code Mode.',
    license: 'MIT',
    type: 'module',
    bin: { 'spinajs-docs-mcp': 'bin/spinajs-docs-mcp.mjs' },
    files: [...BUILT],
    engines: { node: '>=22.23.4' },
    dependencies: runtime,
    keywords: ['spinajs', 'mcp', 'model-context-protocol', 'documentation', 'ai'],
    // Provenance checks that repository.url names the repository the workflow runs in.
    repository: { type: 'git', url: 'git+https://github.com/spinajs/main.git', directory: 'docs-platform/docs-mcp' },
    homepage: 'https://github.com/spinajs/main/tree/v4/docs-platform/docs-mcp#readme',
    publishConfig: { access: 'public' },
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export async function stagePackage(input: { workspaceDir: string; repoRoot: string; outDir: string; version: string }): Promise<void> {
  for (const dir of BUILT) {
    if (!(await exists(join(input.workspaceDir, dir)))) throw new Error(`${dir}/ is missing; run "npm run build" first`);
  }
  const source: unknown = JSON.parse(await readFile(join(input.workspaceDir, 'package.json'), 'utf8'));
  const dependencies: Record<string, string> = {};
  if (typeof source === 'object' && source !== null && 'dependencies' in source && typeof source.dependencies === 'object' && source.dependencies !== null) {
    for (const [name, range] of Object.entries(source.dependencies)) if (typeof range === 'string') dependencies[name] = range;
  }
  await rm(input.outDir, { recursive: true, force: true });
  await mkdir(input.outDir, { recursive: true });
  for (const dir of BUILT) await cp(join(input.workspaceDir, dir), join(input.outDir, dir), { recursive: true });
  await cp(join(input.workspaceDir, 'README.md'), join(input.outDir, 'README.md'));
  await cp(join(input.repoRoot, 'LICENSE'), join(input.outDir, 'LICENSE'));
  await writeFile(join(input.outDir, 'package.json'), `${JSON.stringify(publishedManifest(input.version, dependencies), null, 2)}\n`);
}
