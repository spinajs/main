import { describe, expect, it } from 'vitest';

import { SPINAJS_REPO_URL, packageCitations } from '../../src/packaged/citations.ts';

const commit = 'a'.repeat(40);

describe('packageCitations', () => {
  it('cites a GitHub permalink at the release commit, with the anchor, and no file line', () => {
    const lines = packageCitations({ webUrl: SPINAJS_REPO_URL, commit, siteOrigin: undefined }).lines({
      siteUrl: 'https://docs.example.com/di/01-registering-services/#how-it-works',
      sourcePath: 'di/01-registering-services.md',
    });
    expect(lines).toEqual([`GitHub: https://github.com/spinajs/main/blob/${commit}/docs/di/01-registering-services.md#how-it-works`]);
  });

  it('adds the site URL when the index has a public origin', () => {
    const lines = packageCitations({ webUrl: SPINAJS_REPO_URL, commit, siteOrigin: 'https://docs.test' }).lines({
      siteUrl: 'https://docs.test/upgrading/4.0/',
      sourcePath: 'upgrading/4.0.md',
    });
    expect(lines).toEqual([`GitHub: https://github.com/spinajs/main/blob/${commit}/docs/upgrading/4.0.md`, 'Source: https://docs.test/upgrading/4.0/']);
  });
});
