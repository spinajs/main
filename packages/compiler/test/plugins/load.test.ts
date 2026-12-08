import { expect } from 'chai';
import { join } from 'node:path';
import type { Diagnostic } from '@spinajs/manifest';
import { loadCompilerPlugins, locatePlugins } from '../../src/plugins/load.js';
import { FIXTURES, install } from './support.js';

describe('compiler plugin discovery and load', () => {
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
  const withCode = (diagnostics: Diagnostic[], code: string): Diagnostic[] => diagnostics.filter((d) => d.code === code);

  it('finds spinajs.compiler in the dependency closure, by package name', () => {
    expect(locatePlugins(app).map((l) => l.name)).to.deep.equal(['@fixture/broken', '@fixture/foreign', '@fixture/misnamed', '@fixture/one', '@fixture/two', '@fixture/unbuilt', 'unlisted-plugin']);
  });

  it('finds the plugin of the analysed package itself', () => {
    expect(locatePlugins(join(FIXTURES, 'self')).map((l) => l.name)).to.deep.equal(['@fixture/self']);
  });

  it('loads the plugins the list matches, in name order, and returns the list', async () => {
    const loaded = await loadCompilerPlugins(app);
    expect(loaded.plugins.map((p) => p.name)).to.deep.equal(['@fixture/one', '@fixture/two']);
    expect(loaded.trusted.patterns).to.deep.equal(['@fixture/*']);
  });

  it('does not load a declared plugin the list does not match, and says so once as info', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG001');
    expect(found).to.have.length(1);
    expect(found[0].severity).to.equal('info');
    expect(found[0].message).to.contain('unlisted-plugin').and.to.contain('spinajs.compilerPlugins').and.to.contain('["@fixture/*"]');
  });

  it('fails closed on a missing plugin file and on a module that throws', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG002');
    expect(found.map((d) => d.severity)).to.deep.equal(['error', 'error']);
    expect(found[0].message).to.contain('@fixture/broken').and.to.contain('boom');
    expect(found[1].message).to.contain('@fixture/unbuilt').and.to.contain('build the package first');
  });

  it('refuses a plugin built on another copy of the API and names both', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG003');
    expect(found).to.have.length(1);
    expect(found[0].message).to.contain('@fixture/foreign').and.to.contain('@spinajs/compiler-api 0.0.1 at /elsewhere/compiler-api/lib/define.js').and.to.contain('this compile runs @spinajs/compiler-api');
  });

  it('refuses a plugin whose name is not its package name', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG004');
    expect(found).to.have.length(1);
    expect(found[0].message).to.contain('@fixture/misnamed').and.to.contain('@fixture/someone-else');
  });

  it('trusts nothing when the list is invalid', async () => {
    const loaded = await loadCompilerPlugins(install('bad-list', { '@fixture/one': 'one' }));
    expect(loaded.plugins).to.deep.equal([]);
    expect(loaded.trusted.matches('@spinajs/orm')).to.equal(false);
    expect(withCode(loaded.diagnostics, 'PLG006')[0].message).to.contain('spinajs.compilerPlugins must be a list');
  });
});
