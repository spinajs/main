import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compareDocsVersion, findProjectSpinajs, installRootOf, projectCandidates } from '../../src/packaged/project-version.ts';

async function fakePackage(root: string, name: string, version: string): Promise<void> {
  const dir = join(root, 'node_modules', ...name.split('/'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version }));
}

describe('findProjectSpinajs', () => {
  let sandbox = '';
  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'dp-project-')));
  });
  afterEach(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it('reads the nearest node_modules/@spinajs above a candidate and skips the docs package', async () => {
    const app = join(sandbox, 'app');
    await fakePackage(app, '@spinajs/di', '4.1.2');
    await fakePackage(app, '@spinajs/orm', '4.1.2');
    await fakePackage(app, '@spinajs/docs-mcp', '4.0.0');
    const found = await findProjectSpinajs([join(app, 'src', 'deep')], { boundary: sandbox });
    expect(found?.projectDir).toBe(app);
    expect(found?.versions.get('@spinajs/di')).toBe('4.1.2');
    expect(found?.versions.has('@spinajs/docs-mcp')).toBe(false);
  });

  it('falls through a candidate that holds only the docs package (npx cache)', async () => {
    const npxCache = join(sandbox, 'npx', 'abc');
    await fakePackage(npxCache, '@spinajs/docs-mcp', '4.0.0');
    const app = join(sandbox, 'app');
    await fakePackage(app, '@spinajs/di', '4.0.1');
    const found = await findProjectSpinajs([npxCache, app], { boundary: sandbox });
    expect(found?.projectDir).toBe(app);
  });

  it('returns undefined when no candidate has SpinaJS packages', async () => {
    await expect(findProjectSpinajs([join(sandbox, 'empty')], { boundary: sandbox })).resolves.toBeUndefined();
  });
});

describe('projectCandidates', () => {
  it('orders flag, install root, CLAUDE_PROJECT_DIR and cwd, without duplicates', () => {
    const packageRoot = resolve('/sandbox/app/node_modules/@spinajs/docs-mcp');
    expect(projectCandidates({ flag: '/sandbox/flag', packageRoot, env: { CLAUDE_PROJECT_DIR: '/sandbox/app' }, cwd: '/sandbox/cwd' })).toEqual([
      resolve('/sandbox/flag'),
      resolve('/sandbox/app'),
      resolve('/sandbox/cwd'),
    ]);
  });

  it('finds the install root only for a package inside node_modules/@spinajs', () => {
    expect(installRootOf(resolve('/sandbox/app/node_modules/@spinajs/docs-mcp'))).toBe(resolve('/sandbox/app'));
    expect(installRootOf(resolve('/sandbox/repo/docs-platform/docs-mcp'))).toBeUndefined();
  });
});

describe('compareDocsVersion', () => {
  const project = (versions: Record<string, string>) => ({ projectDir: '/sandbox/app', versions: new Map(Object.entries(versions)) });

  it('matches on major.minor and ignores the patch', () => {
    expect(compareDocsVersion('4.1.0', project({ '@spinajs/di': '4.1.7' }))).toEqual({ kind: 'match', installed: '4.1.7', projectDir: '/sandbox/app' });
  });

  it('reports a mismatch against the highest installed version', () => {
    expect(compareDocsVersion('4.0.3', project({ '@spinajs/di': '4.1.2', '@spinajs/orm': '4.0.9' }))).toEqual({
      kind: 'mismatch',
      installed: '4.1.2',
      docs: '4.0.3',
      projectDir: '/sandbox/app',
    });
  });

  it('is unknown without a project or with unparseable versions', () => {
    expect(compareDocsVersion('4.0.0', undefined)).toEqual({ kind: 'unknown' });
    expect(compareDocsVersion('workspace', project({ '@spinajs/di': '4.0.0' }))).toEqual({ kind: 'unknown' });
  });
});
