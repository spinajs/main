import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCompilerPlugin } from '@spinajs/compiler-api';
import { analyzePackage } from '../../src/analyze-package.js';
import { install } from './support.js';

describe('analyzePackage runs compiler plugins', () => {
  const runApp = install('run-app', { '@fixture/usage': 'usage' });
  const options = { tsconfig: join(runApp, 'tsconfig.json'), packageRoot: runApp };

  it('runs a plugin of the dependency closure after the engine steps and takes what it writes', async () => {
    const fragment = await analyzePackage(options);
    expect(fragment.configUsages.map((u) => [u.path, u.source.file, u.source.line])).to.deep.equal([
      ['fixture.Billing', 'src/index.ts', 1],
      ['fixture.Shipping', 'src/index.ts', 3],
    ]);
    expect(fragment.diagnostics.filter((d) => d.code === 'FIX001').map((d) => d.message)).to.deep.equal(['services read: 0']);
    expect(fragment.diagnostics.filter((d) => d.severity === 'error')).to.deep.equal([]);
  });

  it('with `plugins` runs exactly those and does not look for others', async () => {
    const extra = defineCompilerPlugin({ name: '@fixture/extra', writes: ['configUsages'], analyze: (ctx) => ({ configUsages: [{ path: 'extra', source: ctx.sourceRef(ctx.sourceFiles[0]) }] }) });
    const fragment = await analyzePackage({ ...options, plugins: [extra] });
    expect(fragment.configUsages.map((u) => u.path)).to.deep.equal(['extra']);
    expect(fragment.diagnostics.filter((d) => d.code.startsWith('FIX') || d.code.startsWith('PLG'))).to.deep.equal([]);
  });

  it('refuses a plugin that writes a key an engine step writes, and says so', async () => {
    const clash = defineCompilerPlugin({ name: '@fixture/clash', writes: ['authz.entryPoints'], analyze: () => ({ authz: { entryPoints: [] } }) });
    const fragment = await analyzePackage({ ...options, plugins: [clash] });
    const found = fragment.diagnostics.filter((d) => d.code === 'PLG008');
    expect(found).to.have.length(1);
    expect(found[0].message).to.equal("compiler plugins engine:authz and @fixture/clash both write 'authz'; neither is run");
  });

  it('gives a package without plugins the fragment it always had', async () => {
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic' });
    expect(Object.keys(fragment)).to.deep.equal(Object.keys(JSON.parse(JSON.stringify(fragment)) as object));
    expect(fragment.diagnostics.filter((d) => d.code.startsWith('PLG'))).to.deep.equal([]);
    expect(fragment).to.deep.equal(JSON.parse(readFileSync('test/__snapshots__/pkg-basic.fragment.json', 'utf8')));
  });
});
