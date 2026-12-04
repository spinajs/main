import { describe, expect, it } from 'vitest';

import { localCitations } from '../src/citations.ts';

const SECTION = { siteUrl: 'https://docs.example.com/di/01-registering-services/#how-it-works', sourcePath: 'di/01-registering-services.md' };

describe('localCitations', () => {
  it('cites the repository file and its GitHub URL with the anchor', () => {
    const citations = localCitations({ siteOrigin: undefined, webUrl: 'https://github.com/spinajs/main', ref: 'v4' });
    expect(citations.lines(SECTION)).toEqual([
      'File: docs/di/01-registering-services.md',
      'GitHub: https://github.com/spinajs/main/blob/v4/docs/di/01-registering-services.md#how-it-works',
    ]);
  });

  it('encodes branch and path segments and adds the site URL when an origin is configured', () => {
    const citations = localCitations({ siteOrigin: 'https://docs.spinajs.dev', webUrl: 'https://github.com/spinajs/main', ref: 'feature/a b' });
    expect(citations.lines({ siteUrl: 'https://docs.spinajs.dev/x/', sourcePath: 'x/a b.md' })).toEqual([
      'File: docs/x/a b.md',
      'GitHub: https://github.com/spinajs/main/blob/feature/a%20b/docs/x/a%20b.md',
      'Source: https://docs.spinajs.dev/x/',
    ]);
  });

  it('prints only the file without a remote', () => {
    expect(localCitations({ siteOrigin: undefined, webUrl: undefined, ref: 'main' }).lines(SECTION)).toEqual(['File: docs/di/01-registering-services.md']);
  });
});
