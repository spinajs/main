import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSiteSettings } from '../src/env.ts';

const siteDir = resolve('/sandbox/repo/docs-platform/site');

describe('readSiteSettings', () => {
  it('defaults to the repository two folders up and the placeholder origin', () => {
    expect(readSiteSettings({}, siteDir)).toEqual({
      repoRoot: resolve('/sandbox/repo'),
      docsDir: join(resolve('/sandbox/repo'), 'docs'),
      outDir: undefined,
      astroCacheDir: undefined,
      siteOrigin: 'https://docs.example.com',
      repoUrl: 'https://github.com/spinajs/main',
      editBranch: 'v4',
    });
  });

  it('takes overrides from the environment', () => {
    const settings = readSiteSettings(
      { DOCS_REPO_ROOT: '/sandbox/other', DOCS_SITE_ORIGIN: 'https://docs.test/', DOCS_REPO_URL: 'https://git.test/x/', DOCS_EDIT_BRANCH: '', DOCS_OUT_DIR: '/sandbox/out' },
      siteDir,
    );
    expect(settings).toMatchObject({ repoRoot: resolve('/sandbox/other'), siteOrigin: 'https://docs.test', repoUrl: 'https://git.test/x', editBranch: undefined, outDir: '/sandbox/out' });
  });
});
