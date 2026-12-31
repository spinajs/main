import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCompilerPlugin, type SchemaHooks } from '@spinajs/compiler-api';
import { validateFragment, type AiToolEntry, type SourceRef } from '@spinajs/manifest';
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

  it('derives schemas with the schema hooks of the plugins it runs; the first in the run list answers', async () => {
    const answering = (format: string): SchemaHooks => ({ handlers: [(_derive, type) => (type.getSymbol()?.name === 'UserCreated' ? { type: 'string', format } : undefined)] });
    const a = defineCompilerPlugin({ name: '@fixture/a', schema: answering('a') });
    const b = defineCompilerPlugin({ name: '@fixture/b', schema: answering('b') });
    const schemaWith = async (plugins: Array<typeof a>) => (await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic', plugins })).schemas['spinajs/pkg-basic/UserCreated'];
    expect(await schemaWith([a, b])).to.deep.equal({ $id: 'spinajs/pkg-basic/UserCreated', type: 'string', format: 'a' });
    expect(await schemaWith([b, a])).to.have.property('format', 'b');
  });

  it('reports a schema hook that throws against its plugin, once, and derives as if it had no answer', async () => {
    const fail = (): never => {
      throw new Error('boom');
    };
    const broken = defineCompilerPlugin({ name: '@fixture/broken-schema', schema: { excludeMember: fail, handlers: [fail], wrapper: fail } });
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic', plugins: [broken] });
    const problems = fragment.diagnostics.filter((d) => d.code === 'PLG011').map((d) => d.message).sort();
    expect(problems).to.deep.equal(['excludeMember', 'handlers', 'wrapper'].map((hook) => `compiler plugin @fixture/broken-schema threw in schema.${hook}: boom`));
    const pinned = JSON.parse(readFileSync('test/__snapshots__/pkg-basic.fragment.json', 'utf8')) as { schemas: object };
    expect(fragment.schemas).to.deep.equal(pinned.schemas);
  });

  it('takes the aiTools a plugin writes: sorted by source, after the other lists, valid for the schema', async () => {
    const tool = (name: string, source: SourceRef): AiToolEntry => ({ name, target: { kind: 'function', export: 'ping' }, effect: 'read', origin: 'untrusted', access: { public: 'a liveness probe returns no data' }, source });
    const tools = defineCompilerPlugin({
      name: '@fixture/tools',
      writes: ['aiTools'],
      analyze: (ctx) => {
        const at = ctx.sourceRef(ctx.sourceFiles[0]);
        return { aiTools: [tool('ops.second', { ...at, line: 9 }), tool('ops.first', { ...at, line: 2 })] };
      },
    });
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic', plugins: [tools] });

    expect(fragment.aiTools?.map((t) => t.name)).to.deep.equal(['ops.first', 'ops.second']);
    const keys = Object.keys(fragment);
    expect(keys.slice(keys.indexOf('queueMessages'), keys.indexOf('schemas'))).to.deep.equal(['queueMessages', 'aiTools', 'authz']);
    expect(fragment.diagnostics.filter((d) => d.code.startsWith('PLG'))).to.deep.equal([]);
    expect(validateFragment(fragment)).to.deep.equal([]);
  });

  it('gives a package without plugins the fragment it always had', async () => {
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic' });
    expect(Object.keys(fragment)).to.deep.equal(Object.keys(JSON.parse(JSON.stringify(fragment)) as object));
    expect(fragment.diagnostics.filter((d) => d.code.startsWith('PLG'))).to.deep.equal([]);
    expect(fragment).to.deep.equal(JSON.parse(readFileSync('test/__snapshots__/pkg-basic.fragment.json', 'utf8')));
  });
});
