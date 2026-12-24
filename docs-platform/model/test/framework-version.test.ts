import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readFrameworkVersion } from '../src/framework-version.ts';

describe('readFrameworkVersion', () => {
  let repo = '';
  const pkg = async (dir: string, manifest: Record<string, unknown>): Promise<void> => {
    await mkdir(join(repo, 'packages', dir), { recursive: true });
    await writeFile(join(repo, 'packages', dir, 'package.json'), JSON.stringify(manifest));
  };

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'dp-version-'));
    await mkdir(join(repo, '.changeset'), { recursive: true });
    await writeFile(join(repo, '.changeset', 'config.json'), JSON.stringify({ fixed: [['@spinajs/*']], ignore: ['@spinajs/example'] }));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('returns the one version of the published @spinajs packages', async () => {
    await pkg('di', { name: '@spinajs/di', version: '4.1.0' });
    await pkg('orm', { name: '@spinajs/orm', version: '4.1.0' });
    await pkg('example', { name: '@spinajs/example', version: '0.0.1' });
    await pkg('private', { name: '@spinajs/internal', version: '9.9.9', private: true });
    await pkg('other', { name: 'left-pad', version: '1.0.0' });
    await expect(readFrameworkVersion(repo)).resolves.toBe('4.1.0');
  });

  it('fails when the fixed group disagrees', async () => {
    await pkg('di', { name: '@spinajs/di', version: '4.1.0' });
    await pkg('orm', { name: '@spinajs/orm', version: '4.0.9' });
    await expect(readFrameworkVersion(repo)).rejects.toThrow(/share one version; found 4\.1\.0 \(@spinajs\/di\); 4\.0\.9 \(@spinajs\/orm\)/);
  });
});
