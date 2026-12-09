import { expect } from 'chai';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_COMPILER_PLUGINS, NO_PACKAGES, packageList, readPluginList } from '../src/index.js';

function packageAt(pkg: object): string {
  const dir = mkdtempSync(join(tmpdir(), 'cx-list-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  return dir;
}

describe('the plugin list', () => {
  it('matches a package name exactly and a scope glob by its scope', () => {
    const list = packageList(['@acme/*', 'my-app', '@other/one']);
    expect(['@acme/billing', 'my-app', '@other/one'].every((name) => list.matches(name))).to.equal(true);
    expect(['@acme', '@acmee/billing', 'my-app-2', '@other/two', 'acme'].some((name) => list.matches(name))).to.equal(false);
    expect(list.patterns).to.deep.equal(['@acme/*', 'my-app', '@other/one']);
  });

  it('matches only package names: a key that leaves its folder is none', () => {
    expect(['@acme/../evil', '@acme/..\\evil', '@acme/a/b'].some((name) => packageList(['@acme/*']).matches(name))).to.equal(false);
    expect(packageList(['x']).matches('x/../x')).to.equal(false);
  });

  it('is @spinajs/* when the package sets nothing', () => {
    expect(DEFAULT_COMPILER_PLUGINS).to.deep.equal(['@spinajs/*']);
    const list = readPluginList(packageAt({ name: 'app' }));
    expect(list.matches('@spinajs/orm')).to.equal(true);
    expect(list.matches('app')).to.equal(false);
  });

  it('reads the list of the package, which replaces the default', () => {
    const list = readPluginList(packageAt({ name: 'app', spinajs: { compilerPlugins: ['@acme/*', 'app'] } }));
    expect(list.matches('app')).to.equal(true);
    expect(list.matches('@spinajs/orm')).to.equal(false);
  });

  it('refuses a pattern that is neither a package name nor a scope glob', () => {
    for (const pattern of ['*', '@acme/*-plugin', 'acme*', '', '../x', '@acme/', '@*/x']) {
      expect(() => packageList([pattern]), pattern).to.throw(`spinajs.compilerPlugins: '${pattern}' is neither a package name nor a scope glob such as '@acme/*'`);
    }
  });

  it('refuses a setting that is not a list of strings', () => {
    expect(() => readPluginList(packageAt({ name: 'app', spinajs: { compilerPlugins: '@acme/*' } }))).to.throw('spinajs.compilerPlugins must be a list of package names and scope globs');
    expect(() => readPluginList(packageAt({ name: 'app', spinajs: { compilerPlugins: ['@acme/*', 1] } }))).to.throw('spinajs.compilerPlugins must be a list of package names and scope globs');
  });

  it('NO_PACKAGES matches nothing', () => {
    expect(NO_PACKAGES.matches('@spinajs/orm')).to.equal(false);
    expect(NO_PACKAGES.patterns).to.deep.equal([]);
  });
});
