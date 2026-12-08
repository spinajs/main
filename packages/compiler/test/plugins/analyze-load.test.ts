import { expect } from 'chai';
import { join } from 'node:path';
import { analyzePackage } from '../../src/analyze-package.js';
import { install } from './support.js';

describe('analyzePackage and compiler plugins', () => {
  const plg = (codes: string[]): string[] => codes.filter((code) => code.startsWith('PLG')).sort();

  it('reports what the loader found for the package', async () => {
    const app = install('app', {
      '@fixture/broken': 'broken',
      '@fixture/foreign': 'foreign',
      '@fixture/misnamed': 'misnamed',
      '@fixture/one': 'one',
      '@fixture/two': 'two',
      '@fixture/unbuilt': 'unbuilt',
      'plain-dep': 'plain',
      'unlisted-plugin': 'unlisted',
    });
    const fragment = await analyzePackage({ tsconfig: join(app, 'tsconfig.json'), packageRoot: app });
    expect(plg(fragment.diagnostics.map((d) => d.code))).to.deep.equal(['PLG001', 'PLG002', 'PLG002', 'PLG003', 'PLG004']);
  });

  it('reports nothing for a package without plugins in its closure', async () => {
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic' });
    expect(plg(fragment.diagnostics.map((d) => d.code))).to.deep.equal([]);
  });
});
