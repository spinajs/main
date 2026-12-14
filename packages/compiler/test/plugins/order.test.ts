import { expect } from 'chai';
import { orderPlugins, type Orderable, type PluginOrder } from '../../src/plugins/order.js';

const names = (result: PluginOrder<Orderable>): string[] => result.order.map((p) => p.name);
const codes = (result: PluginOrder<Orderable>): string[] => result.diagnostics.map((d) => d.code);
const keep = (entry: unknown): unknown => entry;

describe('compiler plugin order', () => {
  it('keeps the input order of plugins that do not depend on each other', () => {
    const result = orderPlugins([{ name: 'b', writes: ['models'] }, { name: 'a', writes: ['migrations'] }, { name: 'c' }]);
    expect(names(result)).to.deep.equal(['b', 'a', 'c']);
    expect(result.diagnostics).to.deep.equal([]);
  });

  it('runs a plugin after every writer of what it reads', () => {
    const result = orderPlugins([{ name: 'reader', reads: ['values'] }, { name: 'w1', writes: ['values'] }, { name: 'w2', writes: ['values'] }]);
    expect(names(result)).to.deep.equal(['w1', 'w2', 'reader']);
  });

  it('orders by key: the pair that mirrors authz and authz-orm runs', () => {
    const authzOrm: Orderable = { name: '@fixture/authz-orm', writes: ['authz.resources', 'authz.permissions', 'authz.findings', 'authz.flow'], reads: ['authz.entryPoints'], amend: { models: keep } };
    const authz: Orderable = { name: '@fixture/authz', writes: ['authz.entryPoints', 'authz.ignores'], reads: ['controllers'] };
    const http: Orderable = { name: '@fixture/http', writes: ['controllers'] };
    const orm: Orderable = { name: '@fixture/orm', writes: ['models'] };
    const result = orderPlugins([authzOrm, authz, http, orm]);
    expect(names(result)).to.deep.equal(['@fixture/http', '@fixture/authz', '@fixture/orm', '@fixture/authz-orm']);
    expect(result.diagnostics).to.deep.equal([]);
  });

  it('with whole-section writes the same pair cannot run, and both are named', () => {
    const result = orderPlugins([{ name: '@fixture/authz', writes: ['authz'], reads: ['controllers'] }, { name: '@fixture/authz-orm', writes: ['authz'], reads: ['models'] }]);
    expect(names(result)).to.deep.equal([]);
    expect(codes(result)).to.deep.equal(['PLG008']);
    expect(result.diagnostics[0].message).to.equal("compiler plugins @fixture/authz and @fixture/authz-orm both write 'authz'; neither is run");
  });

  it('a whole-section write and a key write of the same section collide', () => {
    const result = orderPlugins([{ name: 'a', writes: ['tenancy'] }, { name: 'b', writes: ['tenancy.models'] }, { name: 'c', writes: ['models'] }]);
    expect(names(result)).to.deep.equal(['c']);
    expect(codes(result)).to.deep.equal(['PLG008']);
    expect(result.diagnostics[0].message).to.equal("compiler plugins a and b both write 'tenancy'; neither is run");
  });

  it('a read of a whole object section waits for every writer of one of its keys', () => {
    const result = orderPlugins([{ name: 'reader', reads: ['authz'] }, { name: 'k1', writes: ['authz.entryPoints'] }, { name: 'k2', writes: ['authz.resources'] }]);
    expect(names(result)).to.deep.equal(['k1', 'k2', 'reader']);
  });

  it('an amender runs after the writers of the list, a reader after its amenders', () => {
    const result = orderPlugins([{ name: 'reader', reads: ['models'] }, { name: 'amender', amend: { models: keep } }, { name: 'writer', writes: ['models'] }]);
    expect(names(result)).to.deep.equal(['writer', 'amender', 'reader']);
  });

  it('two amenders of one list do not wait for each other', () => {
    const result = orderPlugins([{ name: 'b', amend: { models: keep }, reads: ['models'] }, { name: 'a', amend: { models: keep } }]);
    expect(names(result)).to.deep.equal(['b', 'a']);
  });

  it('reports a cycle, says who waits for whom, and still runs the others', () => {
    const result = orderPlugins([{ name: 'a', reads: ['migrations'], writes: ['schedules'] }, { name: 'b', reads: ['schedules'], writes: ['migrations'] }, { name: 'c', writes: ['models'] }]);
    expect(names(result)).to.deep.equal(['c']);
    expect(codes(result)).to.deep.equal(['PLG005']);
    expect(result.diagnostics[0].message).to.equal("compiler plugins wait for each other and are not run: a waits for b ('migrations'); b waits for a ('schedules')");
  });

  it('refuses unknown paths, reading or amending what it writes, and hooks on a section that is no list', () => {
    const unknownPath: Orderable = JSON.parse('{ "name": "unknown", "writes": ["nothing"], "reads": ["authz.ir"] }');
    const result = orderPlugins([
      unknownPath,
      { name: 'self-reader', writes: ['models'], reads: ['models'] },
      { name: 'self-amender', writes: ['models'], amend: { models: keep } },
      { name: 'object-hooks', amend: { authz: keep }, publish: { tenancy: keep } },
      { name: 'fine', writes: ['models'] },
    ]);
    expect(names(result)).to.deep.equal(['fine']);
    expect(codes(result)).to.deep.equal(['PLG006', 'PLG006', 'PLG006', 'PLG006']);
    expect(result.diagnostics[0].message).to.equal("compiler plugin unknown is not run: 'nothing' is not a manifest section or a key of one; 'authz.ir' is not a manifest section or a key of one");
    expect(result.diagnostics[1].message).to.contain("it reads 'models', which it writes itself");
    expect(result.diagnostics[2].message).to.contain("it amends 'models', which it writes itself");
    expect(result.diagnostics[3].message).to.contain("'authz' is not a list section").and.to.contain("'tenancy' is not a list section");
  });
});
