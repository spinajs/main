import { expect } from 'chai';
import ts from 'typescript';
import { createMarkerReader, readPluginList } from '@spinajs/compiler-api';
// The declaring modules, not `src/index.js` or `src/flow/index.js`: Phase 2's cx-22 cuts the first and deletes the second.
import { createProgramFromTsconfig } from '../../src/program.js';
import { tenantRunOf } from '../../src/flow/authz-effects.js';
import { CallGraph } from '../../src/flow/call-graph.js';
import type { FunctionLike } from '../../src/flow/call-graph.js';
import { tenantScopeOf } from '../../src/flow/query-values.js';
import { summarize } from '../../src/flow/summaries.js';

const loaded = createProgramFromTsconfig('test/fixtures/tenancy-flow/tsconfig.json');
const markers = createMarkerReader(loaded.checker, readPluginList('test/fixtures/tenancy-flow'));

function file(name: string): ts.SourceFile {
  const found = loaded.sourceFiles.find((f) => f.fileName.endsWith(`/src/${name}`));
  if (found === undefined) throw new Error(`no src/${name}`);
  return found;
}

function calls(root: ts.Node): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

const callee = (call: ts.CallExpression): string => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText());

describe('flow: the markers of the tenancy packages', () => {
  it('reads tenant-scope on the seven acrossTenants declarations of @spinajs/tenancy-orm', () => {
    const across = calls(file('vocabulary.ts')).filter((c) => callee(c) === 'acrossTenants');
    expect(across.map((c) => tenantScopeOf(markers, c))).to.deep.equal(Array<string>(7).fill('all'));
  });

  it('reads tenant-run on runInTenant, runAcrossTenants and forEachTenant of @spinajs/tenancy, and on no other call', () => {
    const runs = calls(file('services.ts')).flatMap((c) => {
      const run = tenantRunOf(c, markers);
      return run === undefined ? [] : [[callee(c), run]];
    });
    expect(runs).to.deep.equal([['runInTenant', 'tenant'], ['runAcrossTenants', 'all'], ['forEachTenant', 'tenant']]);
  });

  it('reads no marker on a function or a method of the same name that the tenancy packages do not declare', () => {
    const lookalikes = calls(file('lookalike.ts')).filter((c) => ['runInTenant', 'acrossTenants'].includes(callee(c)));
    expect(lookalikes.map((c) => [callee(c), tenantRunOf(c, markers) ?? null, tenantScopeOf(markers, c) ?? null])).to.deep.equal([
      ['acrossTenants', null, null],
      ['runInTenant', null, null],
    ]);
  });
});

describe('flow: summaries in a tenant scope', () => {
  const graph = new CallGraph(loaded.program, loaded.sourceFiles);

  function fn(name: string): FunctionLike {
    let found: FunctionLike | undefined;
    const visit = (node: ts.Node): void => {
      if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && graph.nameOf(node) === name) found = node;
      ts.forEachChild(node, visit);
    };
    loaded.sourceFiles.forEach(visit);
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  }

  const summaryOf = (root: string) => summarize(graph, markers, [fn(root)]).summaries.get(fn(root));
  const effectsOf = (root: string) => (summaryOf(root)?.effects ?? []).map((e) => [e.kind, e.model, e.tenancy ?? null, e.path.map((s) => `${s.name}:${s.via}`).join(' > ')]);
  const escapesOf = (root: string) => (summaryOf(root)?.escapes ?? []).map((x) => [callee(x.site), x.path.map((s) => s.name).join(' > ')]);

  it('a query outside every tenant scope has none', () => {
    expect(effectsOf('InvoiceService.open')).to.deep.equal([['read-many', 'Invoice', null, '']]);
    expect(summaryOf('InvoiceService.open')).to.not.have.property('escapes');
  });

  it('what a callback of runInTenant or forEachTenant reaches runs in one tenant', () => {
    expect(effectsOf('InvoiceService.inTenant')).to.deep.equal([['read-many', 'Invoice', 'tenant', 'InvoiceService.open:direct']]);
    expect(effectsOf('InvoiceService.each')).to.deep.equal([['read-many', 'Invoice', 'tenant', 'InvoiceService.open:direct']]);
  });

  it('.acrossTenants() on the builder and a callback of runAcrossTenants run across tenants, and both leave the scope', () => {
    expect(effectsOf('InvoiceService.everywhere')).to.deep.equal([['read-many', 'Invoice', 'all', '']]);
    expect(escapesOf('InvoiceService.everywhere')).to.deep.equal([['acrossTenants', '']]);
    expect(effectsOf('InvoiceService.rollup')).to.deep.equal([['read-many', 'Invoice', 'all', '']]);
    expect(escapesOf('InvoiceService.rollup')).to.deep.equal([['runAcrossTenants', '']]);
  });

  it('leaves the scope in the callback of a relation sync()', () => {
    expect(escapesOf('InvoiceService.relink')).to.deep.equal([['acrossTenants', '']]);
  });

  it('an entry point reaches what it calls one hop further, with the scopes the callees set', () => {
    expect(escapesOf('InvoicesController.everywhere')).to.deep.equal([['acrossTenants', 'InvoiceService.everywhere']]);
    expect(effectsOf('InvoicesController.scoped')).to.deep.equal([['read-many', 'Invoice', 'tenant', 'InvoiceService.inTenant:injected > InvoiceService.open:direct']]);
    expect(effectsOf('InvoicesController.open')).to.deep.equal([['read-many', 'Invoice', null, 'InvoiceService.open:injected']]);
  });
});
