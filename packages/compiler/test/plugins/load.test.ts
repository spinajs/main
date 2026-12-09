import { expect } from 'chai';
import { join } from 'node:path';
import type { Diagnostic } from '@spinajs/manifest';
import { loadCompilerPlugins, locatePlugins } from '../../src/plugins/load.js';
import { APP_PACKAGES, FIXTURES, install } from './support.js';

describe('compiler plugin discovery and load', () => {
  const app = install('app', APP_PACKAGES);
  const withCode = (diagnostics: Diagnostic[], code: string): Diagnostic[] => diagnostics.filter((d) => d.code === code);
  // The fixtures that must never be imported set it before they throw: a load whose result is discarded shows here.
  afterEach(() => delete process.env.SPINAJS_FIXTURE_IMPORTED);

  it('finds spinajs.compiler in the dependency closure, by package name', () => {
    expect(locatePlugins(app).map((l) => l.name)).to.deep.equal(['@fixture/broken', '@fixture/foreign', '@fixture/misnamed', '@fixture/odd-field', '@fixture/one', '@fixture/outside', '@fixture/two', '@fixture/unbuilt', 'impostor-dep', 'odd-field-dep', 'outside-dep', 'unlisted-plugin']);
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
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG001').filter((d) => d.message.startsWith('unlisted-plugin '));
    expect(found).to.have.length(1);
    expect(found[0].severity).to.equal('info');
    expect(found[0].message).to.contain('spinajs.compilerPlugins').and.to.contain('["@fixture/*"]');
    expect(process.env.SPINAJS_FIXTURE_IMPORTED).to.equal(undefined);
  });

  it('judges a package by the name it is installed under, not the name its package.json claims', async () => {
    const { diagnostics } = await loadCompilerPlugins(app);
    expect(diagnostics.filter((d) => d.message.includes('@fixture/impostor'))).to.deep.equal([]);
    expect(withCode(diagnostics, 'PLG001').map((d) => d.message.split(' ')[0])).to.deep.equal(['impostor-dep', 'unlisted-plugin']);
    expect(process.env.SPINAJS_FIXTURE_IMPORTED).to.equal(undefined);
  });

  it('does not trust a dependency key that leaves its folder with ..', async () => {
    const loaded = await loadCompilerPlugins(join(FIXTURES, 'dotdot'));
    expect(loaded.plugins).to.deep.equal([]);
    expect(loaded.diagnostics.filter((d) => d.code !== 'PLG001')).to.deep.equal([]);
    expect(process.env.SPINAJS_FIXTURE_IMPORTED).to.equal(undefined);
  });

  it('refuses a listed spinajs.compiler that is no path inside the package, and leaves an unlisted one out', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG002').filter((d) => d.message.includes('not a path inside the package'));
    expect(found.map((d) => d.message.split(' ')[0])).to.deep.equal(['@fixture/odd-field', '@fixture/outside']);
    expect(found.map((d) => d.severity)).to.deep.equal(['error', 'error']);
  });

  it('fails closed on a missing plugin file and on a module that throws', async () => {
    const found = withCode((await loadCompilerPlugins(app)).diagnostics, 'PLG002').filter((d) => !d.message.includes('not a path inside the package'));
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
