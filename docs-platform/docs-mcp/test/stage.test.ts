import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { publishedManifest, stagePackage } from '../src/stage.ts';

describe('publishedManifest', () => {
  it('is the public @spinajs package with the stamped version and only the runtime dependency', () => {
    const manifest = publishedManifest('4.1.0', { '@jitl/quickjs-wasmfile-release-sync': '0.32.0', 'left-pad': '1.0.0' });
    expect(manifest['dependencies']).toEqual({ '@jitl/quickjs-wasmfile-release-sync': '0.32.0' });
    expect(manifest).toMatchObject({
      name: '@spinajs/docs-mcp',
      version: '4.1.0',
      type: 'module',
      license: 'MIT',
      bin: { 'spinajs-docs-mcp': 'bin/spinajs-docs-mcp.mjs' },
      files: ['bin', 'dist', 'index'],
      dependencies: { '@jitl/quickjs-wasmfile-release-sync': '0.32.0' },
      repository: { type: 'git', url: 'git+https://github.com/spinajs/main.git', directory: 'docs-platform/docs-mcp' },
      publishConfig: { access: 'public' },
    });
    expect(manifest).not.toHaveProperty('private');
    expect(manifest).not.toHaveProperty('devDependencies');
  });
});

describe('stagePackage', () => {
  let sandbox = '';
  afterEach(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it('refuses to stage before the build', async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'dp-stage-'));
    const workspaceDir = join(sandbox, 'ws');
    await mkdir(join(workspaceDir, 'bin'), { recursive: true });
    await writeFile(join(workspaceDir, 'package.json'), JSON.stringify({ dependencies: {} }));
    await expect(stagePackage({ workspaceDir, repoRoot: sandbox, outDir: join(sandbox, 'out'), version: '4.1.0' })).rejects.toThrow(/run "npm run build" first/);
  });

  it('copies bin, dist, index, README and the repository LICENSE', async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'dp-stage-'));
    const workspaceDir = join(sandbox, 'ws');
    for (const dir of ['bin', 'dist', 'index']) await mkdir(join(workspaceDir, dir), { recursive: true });
    await writeFile(join(workspaceDir, 'package.json'), JSON.stringify({ dependencies: { '@jitl/quickjs-wasmfile-release-sync': '0.32.0' } }));
    await writeFile(join(workspaceDir, 'bin', 'spinajs-docs-mcp.mjs'), '');
    await writeFile(join(workspaceDir, 'dist', 'main.js'), '');
    await writeFile(join(workspaceDir, 'index', 'manifest.json'), '{}');
    await writeFile(join(workspaceDir, 'README.md'), '# readme');
    await writeFile(join(sandbox, 'LICENSE'), 'MIT');
    const outDir = join(sandbox, 'out');
    await stagePackage({ workspaceDir, repoRoot: sandbox, outDir, version: '4.1.0' });
    const staged: unknown = JSON.parse(await readFile(join(outDir, 'package.json'), 'utf8'));
    expect(staged).toMatchObject({ name: '@spinajs/docs-mcp', version: '4.1.0' });
    await expect(readFile(join(outDir, 'LICENSE'), 'utf8')).resolves.toBe('MIT');
    await expect(readFile(join(outDir, 'index', 'manifest.json'), 'utf8')).resolves.toBe('{}');
  });
});
