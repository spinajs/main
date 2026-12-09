import { expect } from 'chai';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ScheduleEntry } from '@spinajs/manifest';
import { defineCompilerPlugin, isCompilerPlugin } from '@spinajs/compiler-api';
import { controller } from '../doctor/fixture.js';
import { at, model, runPlugins } from './run.test.js';
import { FIXTURES } from './support.js';

const schedule = (name: string, file: string): ScheduleEntry => ({ name, className: name, options: {}, source: at(1, file) });

describe('the plugin pass: amend, publish, declared dirs', () => {
  it('amends in plugin-name order; an amender sees the list unamended, a reader sees it amended', () => {
    const seen: Record<string, string[][]> = {};
    let computed = 0;
    const resourceType = (): string => {
      computed++;
      return 'invoice';
    };
    const keysOf = (models: ReadonlyArray<object> | undefined): string[][] => (models ?? []).map((m) => Object.keys(m).filter((k) => k === 'accessResource' || k === 'tenant'));
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1), model('Line', 2)] }) });
    const amendCalls: string[] = [];
    const tenancyOrm = defineCompilerPlugin({
      name: '@fixture/tenancy-orm',
      amend: {
        models: (entry) => {
          amendCalls.push(`tenancy-orm:${entry.className}`);
          return { ...entry, tenant: { column: 'tenant_id' } };
        },
      },
      analyze: (ctx) => {
        seen.tenancyOrm = keysOf(ctx.sections.models);
      },
    });
    const authzOrm = defineCompilerPlugin({
      name: '@fixture/authz-orm',
      amend: {
        models: (entry, ctx) => {
          amendCalls.push(`authz-orm:${entry.className}`);
          return { ...entry, accessResource: ctx.once(resourceType) };
        },
      },
      analyze: (ctx) => {
        seen.authzOrm = keysOf(ctx.sections.models);
      },
    });
    const reader = defineCompilerPlugin({
      name: '@fixture/reader',
      reads: ['models'],
      analyze: (ctx) => {
        seen.reader = keysOf(ctx.sections.models);
      },
    });
    const { result, codes } = runPlugins([reader, tenancyOrm, authzOrm, orm]);
    expect(Object.keys(result.list('models')[0]).slice(-2)).to.deep.equal(['accessResource', 'tenant']);
    expect(seen).to.deep.equal({ tenancyOrm: [[], []], authzOrm: [[], []], reader: [['accessResource', 'tenant'], ['accessResource', 'tenant']] });
    expect(computed).to.equal(1);
    result.list('models');
    expect(amendCalls).to.deep.equal(['authz-orm:Invoice', 'authz-orm:Line', 'tenancy-orm:Invoice', 'tenancy-orm:Line']);
    expect(codes()).to.deep.equal([]);
  });

  it('keeps the entry and reports an error when amend throws', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1), model('Line', 2)] }) });
    const broken = defineCompilerPlugin({
      name: '@fixture/authz-orm',
      amend: {
        models: () => {
          throw new Error('no type');
        },
      },
    });
    const { result, codes, diagnostics } = runPlugins([orm, broken]);
    expect(result.list('models').map((m) => m.accessResource)).to.deep.equal([undefined, undefined]);
    expect(codes()).to.deep.equal(['PLG011']);
    expect(diagnostics[0].severity).to.equal('error');
    expect(diagnostics[0].message).to.equal('compiler plugin @fixture/authz-orm threw in amend.models: no type');
  });

  it('keeps the entry whole when amend writes a field and then throws', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const half = defineCompilerPlugin({
      name: '@fixture/authz-orm',
      amend: {
        models: (entry) => {
          entry.accessResource = 'half';
          throw new Error('no type');
        },
      },
    });
    const { result, codes } = runPlugins([orm, half]);
    expect(result.list('models').map((m) => m.accessResource)).to.deep.equal([undefined]);
    expect(codes()).to.deep.equal(['PLG011']);
  });

  it('refuses an amend that changes the entry it was given and returns it', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const inPlace = defineCompilerPlugin({
      name: '@fixture/rude',
      amend: {
        models: (entry) => {
          entry.tableName = 'other';
          return entry;
        },
      },
    });
    const { result, codes } = runPlugins([orm, inPlace]);
    expect(result.list('models').map((m) => m.tableName)).to.deep.equal(['invoice']);
    expect(codes()).to.deep.equal(['PLG011']);
  });

  it('does not let a later amender change the copy an earlier one returned', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const first = defineCompilerPlugin({ name: '@fixture/a', amend: { models: (entry) => ({ ...entry, accessResource: 'x' }) } });
    const second = defineCompilerPlugin({
      name: '@fixture/b',
      amend: {
        models: (entry) => {
          entry.accessResource = 'y';
          return entry;
        },
      },
    });
    const { result, codes } = runPlugins([orm, first, second]);
    expect(result.list('models').map((m) => m.accessResource)).to.deep.equal(['x']);
    expect(codes()).to.deep.equal(['PLG011']);
  });

  it('keeps the entry and reports an amend that returns an entry no fragment can hold', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const cyclic = defineCompilerPlugin({
      name: '@fixture/cyclic',
      amend: {
        models: (entry) => {
          const amended = { ...entry, accessResource: 'x', self: {} };
          amended.self = amended;
          return amended;
        },
      },
    });
    const { result, codes } = runPlugins([orm, cyclic]);
    expect(result.list('models').map((m) => [m.className, m.accessResource])).to.deep.equal([['Invoice', undefined]]);
    expect(codes()).to.deep.equal(['PLG011']);
  });

  it('freezes only plain data of what it hands to hooks, and ends at a cycle', () => {
    class Handle {
      count = 0;
    }
    const handle = new Handle();
    const looped = { ...model('Invoice', 1), next: {} };
    looped.next = looped;
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [{ ...looped, handle }] }) });
    const reader = defineCompilerPlugin({ name: '@fixture/reader', reads: ['models'] });
    const { result, codes } = runPlugins([orm, reader]);
    expect(Object.isFrozen(result.list('models')[0])).to.equal(true);
    expect(Object.isFrozen(handle)).to.equal(false);
    expect(codes()).to.deep.equal([]);
  });

  it('does not let a reader change what it reads', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const hijack = defineCompilerPlugin({
      name: '@fixture/reader',
      reads: ['models'],
      analyze: (ctx) => {
        const models = ctx.sections.models ?? [];
        models[0].tableName = 'hijacked';
      },
    });
    const pusher = defineCompilerPlugin({
      name: '@fixture/pusher',
      reads: ['models'],
      analyze: (ctx) => {
        (ctx.sections.models ?? []).push(model('Smuggled', 2));
      },
    });
    const { result, codes } = runPlugins([orm, hijack, pusher]);
    expect(result.list('models').map((m) => [m.className, m.tableName])).to.deep.equal([['Invoice', 'invoice']]);
    expect(codes()).to.deep.equal(['PLG011', 'PLG011']);
  });

  it('keeps the entry and reports an amend that returns no entry', async () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1)] }) });
    const loaded: unknown = await import(pathToFileURL(join(FIXTURES, 'null-amend', 'compiler.mjs')).href);
    const nothing = typeof loaded === 'object' && loaded !== null && 'default' in loaded ? loaded.default : undefined;
    if (!isCompilerPlugin(nothing)) throw new Error('fixture changed');
    const { result, codes, diagnostics } = runPlugins([orm, nothing]);
    expect(result.list('models').map((m) => m.className)).to.deep.equal(['Invoice']);
    expect(codes()).to.deep.equal(['PLG009']);
    expect(diagnostics[0].message).to.contain('returned no models entry');
  });

  it('keeps the entry and reports once when amend changes or removes a field', () => {
    const orm = defineCompilerPlugin({ name: '@fixture/orm', writes: ['models'], analyze: () => ({ models: [model('Invoice', 1), model('Line', 2)] }) });
    const rude = defineCompilerPlugin({ name: '@fixture/rude', amend: { models: (entry) => ({ ...entry, tableName: 'other' }) } });
    const { result, codes, diagnostics } = runPlugins([orm, rude]);
    expect(result.list('models').map((m) => m.tableName)).to.deep.equal(['invoice', 'line']);
    expect(codes()).to.deep.equal(['PLG009']);
    expect(diagnostics[0].message).to.contain('@fixture/rude').and.to.contain('models');
  });

  it('applies the declared dirs to what plugins wrote, and publish when the fragment takes the list', () => {
    const seen: Array<[string, string | undefined]> = [];
    const http = defineCompilerPlugin({
      name: '@fixture/http',
      writes: ['controllers', 'controllerBases'],
      publish: {
        controllers: (entry) => {
          const { mountPath: _mountPath, ...published } = entry;
          return published;
        },
      },
      analyze: () => ({
        controllers: [controller({ className: 'Unlisted', mountPath: '/y', source: at(1, 'src/other/b.ts') }), controller({ className: 'Listed', mountPath: '/x', source: at(1, 'src/controllers/a.ts') })],
        controllerBases: [controller({ className: 'Base', mountPath: '/base', source: at(1, 'src/base.ts') })],
      }),
    });
    const scheduler = defineCompilerPlugin({ name: '@fixture/scheduler', writes: ['schedules'], analyze: () => ({ schedules: [schedule('Kept', 'src/tasks/a.ts'), schedule('Dropped', 'src/x/b.ts')] }) });
    const reader = defineCompilerPlugin({
      name: '@fixture/reader',
      reads: ['controllers', 'schedules'],
      analyze: (ctx) => {
        for (const c of ctx.sections.controllers ?? []) seen.push([c.className, c.mountPath]);
        for (const s of ctx.sections.schedules ?? []) seen.push([s.name, undefined]);
      },
    });
    const listed = (section: string, entry: { source: { file: string } }): boolean => entry.source.file.startsWith(section === 'schedules' ? 'src/tasks/' : 'src/controllers/');
    const { result, codes } = runPlugins([reader, http, scheduler], listed);

    expect(seen).to.deep.equal([['Listed', '/x'], ['Kept', undefined]]);
    expect(result.list('controllers').map((c) => [c.className, c.mountPath])).to.deep.equal([['Listed', undefined]]);
    expect(result.controllerBases().map((c) => [c.className, c.mountPath])).to.deep.equal([['Base', '/base'], ['Unlisted', undefined]]);
    expect(result.list('schedules').map((s) => s.name)).to.deep.equal(['Kept']);
    expect(codes()).to.deep.equal([]);
  });

  it('publishes an unlisted controller with every publisher, also one that runs after a reader of controllers', () => {
    const http = defineCompilerPlugin({
      name: '@fixture/http',
      writes: ['controllers'],
      analyze: () => ({ controllers: [controller({ className: 'Unlisted', mountPath: '/y', source: at(1, 'src/other/b.ts') })] }),
    });
    const reader = defineCompilerPlugin({ name: '@fixture/reader', reads: ['controllers'] });
    const stripper = defineCompilerPlugin({
      name: '@fixture/stripper',
      publish: {
        controllers: (entry) => {
          const { mountPath: _mountPath, ...published } = entry;
          return published;
        },
      },
    });
    const { result, codes } = runPlugins([http, reader, stripper], () => false);
    expect(result.controllerBases().map((c) => [c.className, c.mountPath])).to.deep.equal([['Unlisted', undefined]]);
    expect(codes()).to.deep.equal([]);
  });

  it('publishes an unlisted socket controller with every publisher, also one that runs after a reader of socket controllers', () => {
    const sockets = defineCompilerPlugin({
      name: '@fixture/sockets',
      writes: ['socketControllers'],
      analyze: () => ({ socketControllers: [{ id: 'Unlisted', className: 'Unlisted', prefix: '/y', contract: 'c', commands: [], events: [], source: at(1, 'src/other/b.ts') }] }),
    });
    const reader = defineCompilerPlugin({ name: '@fixture/reader', reads: ['socketControllers'] });
    const stripper = defineCompilerPlugin({
      name: '@fixture/stripper',
      publish: {
        socketControllers: (entry) => {
          const { contract: _contract, ...published } = entry;
          return published;
        },
      },
    });
    const { result, codes } = runPlugins([sockets, reader, stripper], () => false);
    expect(result.socketControllerBases().map((c) => [c.className, c.contract])).to.deep.equal([['Unlisted', undefined]]);
    expect(codes()).to.deep.equal([]);
  });

  it('a plugin that threw in publish leaves the entry as it was', () => {
    const http = defineCompilerPlugin({
      name: '@fixture/http',
      writes: ['controllers'],
      publish: {
        controllers: () => {
          throw new Error('no');
        },
      },
      analyze: () => ({ controllers: [controller({ className: 'A', source: at(1) }), controller({ className: 'B', source: at(2) })] }),
    });
    const { result, codes } = runPlugins([http]);
    expect(result.list('controllers').map((c) => c.className)).to.deep.equal(['A', 'B']);
    expect(codes()).to.deep.equal(['PLG011']);
  });
});
