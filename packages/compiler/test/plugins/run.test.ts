import { expect } from 'chai';
import { join } from 'node:path';
import type { ModelEntry, SourceRef } from '@spinajs/manifest';
import { defineCompilerPlugin } from '@spinajs/compiler-api';
import { createContext, pluginContext, type ExtractorContext } from '../../src/context.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { orderPlugins } from '../../src/plugins/order.js';
import { PluginRun, type Runnable } from '../../src/plugins/run.js';
import { FIXTURES } from './support.js';

const root = join(FIXTURES, 'app');
const loaded = createProgramFromTsconfig(join(root, 'tsconfig.json'));

export const at = (line: number, file = 'src/index.ts'): SourceRef => ({ file, line, col: 1, package: 'plugins-app' });
export const model = (className: string, line: number): ModelEntry => ({ id: `plugins-app:${className}`, className, tableName: className.toLowerCase(), columns: [], relations: [], source: at(line) });

/** Orders and runs `plugins` on the fixture package; `listed` is the declared-dirs rule. */
export function runPlugins(plugins: Array<Runnable<ExtractorContext>>, listed: (section: string, entry: { source: SourceRef }) => boolean = () => true) {
  const base = createContext(loaded, 'plugins-app', root);
  const ordered = orderPlugins(plugins);
  const result = new PluginRun(ordered.order, { contextFor: (_plugin, sections) => pluginContext(base, sections), listed, report: (d) => base.diagnostics.push(d) }).run();
  return { result, diagnostics: base.diagnostics, codes: (): string[] => [...ordered.diagnostics, ...base.diagnostics].map((d) => d.code) };
}

const entryPoint = { kind: 'cli' as const, id: 'seed', access: [], source: at(3) };
const noFlow = { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 };

describe('the plugin pass', () => {
  it('joins the lists of several writers and sorts them by source; a tie keeps run order', () => {
    const first = defineCompilerPlugin({ name: '@fixture/b', writes: ['models'], analyze: () => ({ models: [model('Late', 9), model('TieOne', 5)] }) });
    const second = defineCompilerPlugin({ name: '@fixture/a', writes: ['models'], analyze: () => ({ models: [model('Early', 2), model('TieTwo', 5)] }) });
    const { result, codes } = runPlugins([first, second]);
    expect(result.list('models').map((m) => m.className)).to.deep.equal(['Early', 'TieOne', 'TieTwo', 'Late']);
    expect(result.list('migrations')).to.deep.equal([]);
    expect(codes()).to.deep.equal([]);
  });

  it('leaves out what a plugin returns outside its writes and keeps what it declared', () => {
    const plugin = defineCompilerPlugin({ name: '@fixture/greedy', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)], queueMessages: [], authz: { resources: [] } }) });
    const { result, codes, diagnostics } = runPlugins([plugin]);
    expect(result.list('models')).to.have.length(1);
    expect(codes()).to.deep.equal(['PLG007', 'PLG007']);
    expect(diagnostics[0].message).to.equal('compiler plugin @fixture/greedy returned queueMessages, which it does not declare in writes; it is left out');
    expect(diagnostics[1].message).to.contain('authz.resources');
  });

  it('keeps a refused list out of the result', () => {
    const plugin = defineCompilerPlugin({ name: '@fixture/greedy', writes: ['models'], analyze: () => ({ schedules: [{ name: 'Sneaky', className: 'Sneaky', options: {}, source: at(1) }] }) });
    const { result, codes } = runPlugins([plugin]);
    expect(result.list('schedules')).to.deep.equal([]);
    expect(codes()).to.deep.equal(['PLG007']);
  });

  it('lets what an engine step throws fail the compile', () => {
    const step: Runnable<ExtractorContext> = {
      name: 'engine:broken',
      analyze: () => {
        throw new Error('engine bug');
      },
    };
    expect(() => runPlugins([step])).to.throw('engine bug');
  });

  it('puts an object section together by key, in fragment order, and lets one writer read a key of the other', () => {
    const authz = defineCompilerPlugin({ name: '@fixture/authz', writes: ['authz.entryPoints', 'authz.ignores'], analyze: () => ({ authz: { ignores: [], entryPoints: [entryPoint] } }) });
    const authzOrm = defineCompilerPlugin({
      name: '@fixture/authz-orm',
      writes: ['authz.resources', 'authz.permissions', 'authz.findings', 'authz.flow'],
      reads: ['authz.entryPoints'],
      analyze: (ctx) => ({ authz: { flow: { ...noFlow, entryPoints: ctx.sections.authz?.entryPoints?.length ?? -1 }, findings: [], permissions: [], resources: [] } }),
    });
    const { result, codes } = runPlugins([authzOrm, authz]);
    const section = result.keyed('authz');
    expect(Object.keys(section ?? {})).to.deep.equal(['resources', 'permissions', 'entryPoints', 'findings', 'ignores', 'flow']);
    expect(section?.flow.entryPoints).to.equal(1);
    expect(section?.entryPoints).to.deep.equal([entryPoint]);
    expect(codes()).to.deep.equal([]);
  });

  it('fills a key whose owner did not run with its empty value', () => {
    const authz = defineCompilerPlugin({ name: '@fixture/authz', writes: ['authz.entryPoints', 'authz.ignores'], analyze: () => ({ authz: { entryPoints: [entryPoint], ignores: [] } }) });
    expect(runPlugins([authz]).result.keyed('authz')).to.deep.equal({ resources: [], permissions: [], entryPoints: [entryPoint], findings: [], ignores: [], flow: noFlow });
  });

  it('writes an optional key after the required ones, and leaves it out while it is empty', () => {
    const ignore = { code: 'TEN002', reason: 'report', source: at(4) };
    const reach = { kind: 'escape' as const, entry: { kind: 'route' as const, id: 'GET /a' }, path: 'A.run', source: at(6) };
    const tenancy = (reaches: Array<typeof reach>) => defineCompilerPlugin({ name: '@fixture/tenancy', writes: ['tenancy.ignores', 'tenancy.reaches'], analyze: () => ({ tenancy: { reaches, ignores: [ignore] } }) });
    expect(Object.keys(runPlugins([tenancy([])]).result.keyed('tenancy') ?? {})).to.deep.equal(['models', 'entryPoints', 'escapes', 'ignores']);
    const { result, codes } = runPlugins([tenancy([reach])]);
    expect(Object.keys(result.keyed('tenancy') ?? {})).to.deep.equal(['models', 'entryPoints', 'escapes', 'ignores', 'reaches']);
    expect(result.keyed('tenancy')?.reaches).to.deep.equal([reach]);
    expect(codes()).to.deep.equal([]);
  });

  it('does not write an object section that no plugin wrote, or that its rule says does not exist', () => {
    const empty = defineCompilerPlugin({ name: '@fixture/authz', writes: ['authz.entryPoints', 'authz.ignores'], analyze: () => ({ authz: { entryPoints: [], ignores: [] } }) });
    expect(runPlugins([empty]).result.keyed('authz')).to.equal(undefined);
    expect(runPlugins([]).result.keyed('authz')).to.equal(undefined);
    expect(runPlugins([]).result.keyed('tenancy')).to.equal(undefined);
  });

  it('leaves out an object section output that has a key outside the writes', () => {
    const plugin = defineCompilerPlugin({ name: '@fixture/authz', writes: ['authz.entryPoints'], analyze: () => ({ authz: { entryPoints: [entryPoint], resources: [] } }) });
    const { result, codes, diagnostics } = runPlugins([plugin]);
    expect(result.keyed('authz')).to.equal(undefined);
    expect(codes()).to.deep.equal(['PLG007']);
    expect(diagnostics[0].message).to.contain('returned authz.resources,');
  });

  it('reports a plugin that throws and keeps the output of the others; a plugin may only report', () => {
    const broken = defineCompilerPlugin({
      name: '@fixture/broken',
      writes: ['models'],
      analyze: () => {
        throw new Error('boom');
      },
    });
    const reporter = defineCompilerPlugin({ name: '@fixture/reporter', analyze: (ctx) => ctx.warn('ORM900', 'a report with no section') });
    const fine = defineCompilerPlugin({ name: '@fixture/fine', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const { result, codes, diagnostics } = runPlugins([broken, reporter, fine]);
    expect(result.list('models')).to.have.length(1);
    expect(codes()).to.deep.equal(['PLG011', 'ORM900']);
    expect(diagnostics[0].message).to.equal('compiler plugin @fixture/broken threw in analyze: boom');
    expect(diagnostics[0].severity).to.equal('error');
  });
});
